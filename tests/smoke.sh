#!/usr/bin/env bash
# Smoke test of the built image:  tests/smoke.sh IMAGE
set -euo pipefail
img=$1; name=mds-smoke; old=mds-smoke-old; tmp=$(mktemp -d); mkdir -p "$tmp/cfg" "$tmp/w" "$tmp/cfg1" "$tmp/w1"
trap 'docker rm -f $name $old >/dev/null 2>&1 || true' EXIT
pass() { echo "PASS $*"; }
fail() { echo "FAIL $*"; docker logs $name 2>&1 | tail -60; exit 1; }
curls() { curl -sk --path-as-is --resolve localhost:8443:127.0.0.1 "$@"; }
code() { curls -o /dev/null -w '%{http_code}' "$@"; }
url=https://localhost:8443
is() { local want=$1 what=$2; shift 2; local got; got=$(code "$@"); [ "$got" = "$want" ] && pass "$what" || fail "$what: $got, wanted $want"; }
wait_up() { for i in $(seq 60); do [ "$(code $url/api/me || true)" = 401 ] && return 0; sleep 3; done; return 1; }
login() { curls -c "$1" -o /dev/null -F act=login -F "uname=$2" -F "cppwd=$3" $url/; }
# signed-in API call: api JAR METHOD PATH [JSON]
api() { curls -b "$1" -X "$2" -H 'X-MDS: 1' ${4:+--data-raw "$4"} -o /dev/null -w '%{http_code}' "$url$3"; }

docker run -d --name $name -e DOMAIN=localhost -p 8443:443 -v "$tmp/cfg:/cfg" -v "$tmp/w:/w" "$img" >/dev/null
wait_up && pass "https and api answer" || fail "no answer"

sudo cat "$tmp/cfg/first-passwords.txt" > "$tmp/pw"
admin=$(sed -n 's/^admin.*: //p' "$tmp/pw"); bak=$(sed -n 's/^bak.*: //p' "$tmp/pw")
[ ${#admin} = 16 ] && [ ${#bak} = 16 ] && [ "$admin" != "$bak" ] && pass "random passwords" || fail "passwords"
# the log goes to a file first: `docker logs | grep -q` under pipefail can pass by accident
docker logs $name > "$tmp/log" 2>&1; ! grep -q -e "$admin" -e "$bak" "$tmp/log" && pass "passwords not in the log" || fail "password in log"
! sudo grep -q -r -e "$admin" -e "$bak" "$tmp/cfg/mds" && pass "passwords stored hashed" || fail "plain password in /cfg/mds"

# ----- the phase 1 backup address -----
echo original > "$tmp/f"; echo changed > "$tmp/g"
is 201 "bak uploads" -u "bak:$bak" -T "$tmp/f" $url/backup/f.txt
code -u "bak:$bak" -T "$tmp/g" $url/backup/f.txt >/dev/null
code -u "bak:$bak" -X DELETE $url/backup/f.txt >/dev/null
got=$(curls -u "admin:$admin" $url/backup/f.txt); [ "$got" = original ] && pass "bak cannot change or delete" || fail "file changed: $got"
[ "$(curls -u "bak:$bak" $url/backup/f.txt)" != original ] && pass "bak cannot read" || fail "bak reads"
c=$(code $url/backup/f.txt); [ "$c" != 200 ] && pass "no anonymous read ($c)" || fail "anonymous read"
! curls -u "admin:$admin" "$url/f/?ls" | grep -q "$(docker exec $name hostname)" && pass "hostname hidden" || fail "container hostname shown"

# ----- app, login, api -----
curls -D "$tmp/h" -o "$tmp/index" $url/
grep -qi "^content-security-policy: default-src 'self'" "$tmp/h" && grep -qi '^x-content-type-options: nosniff' "$tmp/h" \
	&& [ -s "$tmp/index" ] && pass "app served with security headers" || fail "app headers"
for p in /f/ /f/nothing/sub/ /backup/ '/f/docs/?x=1'; do
	curls "$url$p" | cmp -s - "$tmp/index" && pass "folder address $p opens the app" || fail "copyparty page at $p"
done
login "$tmp/admin" admin "$admin"; grep -q cppws "$tmp/admin" && pass "admin login" || fail "login"
curls -b "$tmp/admin" $url/api/me | grep -q '"admin": *true' && pass "/api/me" || fail "/api/me"
is 401 "/api/me needs a login" $url/api/me
is 403 "mutation needs X-MDS" -b "$tmp/admin" --data-raw '{}' $url/api/folders

[ "$(api "$tmp/admin" POST /api/folders '{"name":"docs","quota":null}')" = 201 ] && pass "create folder" || fail "create folder"
# without the slash the folder must exist: only the disk tells it from a file
for p in /f/docs /f/backup; do
	curls -b "$tmp/admin" "$url$p" | cmp -s - "$tmp/index" && pass "folder address $p opens the app" || fail "copyparty page at $p"
done
userpw=Smoke-user-pw1
[ "$(api "$tmp/admin" POST /api/users "{\"name\":\"sara\",\"password\":\"$userpw\",\"folders\":[\"docs\"]}")" = 201 ] && pass "create user" || fail "create user"
login "$tmp/sara" sara "$userpw"
curls -b "$tmp/sara" "$url/f/docs/?ls" | grep -q '"files"' && pass "user lists own folder" || fail "user listing"
is 403 "user gets no admin api" -b "$tmp/sara" $url/api/users
c=$(code -b "$tmp/sara" $url/f/backup/f.txt); [ "$c" != 200 ] && pass "user cannot read backup ($c)" || fail "user reads backup"

# ----- iPhone photos: HEIC is converted, the right way up -----
docker exec $name python3 -c 'from PIL import Image
from pillow_heif import register_heif_opener; register_heif_opener()
x = Image.Exif(); x[274] = 6   # stored landscape, shown portrait
Image.new("RGB", (1600, 1200), "red").save("/w/docs/IMG_1.HEIC", exif=x.tobytes())'
curls -b "$tmp/sara" -D "$tmp/h" -o "$tmp/th" "$url/f/docs/IMG_1.HEIC?th=jf3"
got=$(docker exec -i $name python3 -c 'import sys,io; from PIL import Image; i=Image.open(io.BytesIO(sys.stdin.buffer.read())); print(i.format, i.width < i.height, i.height >= 1200)' < "$tmp/th" || true)
[[ $got == *"True True" ]] && pass "HEIC preview ($got)" || fail "HEIC preview: $got $(cat "$tmp/h")"
curls -b "$tmp/sara" -D "$tmp/h" -o /dev/null "$url/f/docs/IMG_1.HEIC?th=j"
grep -qi '^content-type: image/jpeg' "$tmp/h" && pass "HEIC list thumbnail" || fail "HEIC thumbnail: $(cat "$tmp/h")"

# ----- uploaded pages must not run -----
echo '<script>alert(1)</script>' > "$tmp/x.html"
echo '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>' > "$tmp/x.svg"
echo '%PDF-1.4' > "$tmp/x.pdf"
for f in x.html x.svg x.pdf; do
	sudo cp "$tmp/$f" "$tmp/w/docs/$f"
done
for f in x.html x.svg; do
	curls -b "$tmp/sara" -D "$tmp/h" -o /dev/null $url/f/docs/$f
	grep -qi '^content-security-policy: sandbox' "$tmp/h" && grep -qi '^x-content-type-options: nosniff' "$tmp/h" \
		&& pass "$f is sandboxed" || fail "$f headers: $(cat "$tmp/h")"
done
curls -b "$tmp/sara" -D "$tmp/h" -o /dev/null $url/f/docs/x.pdf
grep -qi "^content-security-policy: frame-ancestors 'self'" "$tmp/h" && pass "pdf stays viewable" || fail "pdf headers"

# ----- copyparty's own pages and controls are closed -----
for p in '/?h' '/?reload=cfg' '/?Reload=cfg' '/?stack' '/?shares' '/?ru' '/?idp' '/f/?b' '/f/docs/x.html?v' \
		"/f/docs/x.html?mime=text/html" '/f/?ls&h'; do
	is 403 "blocked $p" -b "$tmp/admin" "$url$p"
done
is 404 "no copyparty assets" $url/.cpr/util.js
is 404 "no copyparty assets, encoded" $url/%2ecpr/util.js
is 404 "no index database" -b "$tmp/admin" $url/f/.hist/up2k.db
for p in '/f/docs/../backup/f.txt' '/f/docs/%2e%2e/backup/f.txt' '/f//backup/f.txt' '/f/docs%2f..%2fbackup/f.txt' '/s/x/../../f/?ls'; do
	is 403 "refused $p" -b "$tmp/sara" "$url$p"
done

# ----- a client cannot pass a password in a header or the address -----
c=$(code -H "PW: admin:$admin" $url/f/backup/f.txt); [ "$c" != 200 ] && pass "PW header removed ($c)" || fail "PW header accepted"
is 403 "?pw refused" "$url/f/backup/f.txt?pw=admin:$admin"

# ----- share links -----
spw=smoke.share-pw
c=$(curls -b "$tmp/sara" -o /dev/null -w '%{http_code}' -H 'Content-Type: text/plain' \
	--data-raw "{\"k\":\"smokeshare01\",\"vp\":[\"/f/docs/x.html\"],\"pw\":\"$spw\",\"exp\":\"60\",\"perms\":[\"read\"]}" "$url/f/docs/?share")
[ "$c" = 201 ] && pass "share created" || fail "share $c"
curls "$url/s/smokeshare01/?x=1" | cmp -s - <(curls "$url/s/smokeshare01/") && pass "no copyparty page on a share" || fail "copyparty page on a share"
curls $url/s/smokeshare01/ -D "$tmp/h" -o "$tmp/page"
grep -qi "^content-security-policy: default-src 'self'" "$tmp/h" && [ -s "$tmp/page" ] && pass "share page served" || fail "share page"
c=$(code "$url/s/smokeshare01/x.html"); [ "$c" != 200 ] && pass "share needs its password ($c)" || fail "share open"
c=$(code -H "PW: $spw" "$url/s/smokeshare01/x.html"); [ "$c" != 200 ] && pass "PW header removed on shares ($c)" || fail "PW on share"
# both cookies in one header, as a browser sends them
sid=$(awk '$6=="cppws"{print $7}' "$tmp/sara")
curls -H "Cookie: cppws=$sid; mdsh=$spw" -D "$tmp/h" -o "$tmp/got" "$url/s/smokeshare01/x.html"
cmp -s "$tmp/got" "$tmp/x.html" && pass "password share opens with cookie mdsh" || fail "share download"
! grep -qi '^set-cookie' "$tmp/h" && pass "share does not replace the login cookie" || fail "share sets a cookie"
grep -qi '^content-security-policy: sandbox' "$tmp/h" && pass "shared file is sandboxed" || fail "share headers"
curls -b "$tmp/sara" $url/api/me | grep -q '"sara"' && pass "still signed in" || fail "signed out"
docker logs $name > "$tmp/log" 2>&1; grep -q 'json=(hidden)' "$tmp/log" && ! grep -q -e "$spw" -e "$userpw" "$tmp/log" && pass "share and user passwords not in the log" || fail "password in log"

# ----- folder rename and delete while copyparty holds their indexes -----
[ "$(api "$tmp/admin" PATCH /api/folders/docs '{"name":"papers"}')" = 200 ] && sudo test -f "$tmp/w/papers/x.html" && pass "rename folder" || fail "rename"
curls -b "$tmp/sara" $url/f/papers/x.svg | cmp -s - "$tmp/x.svg" && pass "grant follows the rename" || fail "renamed access"
[ "$(api "$tmp/admin" DELETE /api/folders/papers)" = 409 ] && pass "non-empty folder kept" || fail "delete non-empty"
api "$tmp/admin" POST /api/folders '{"name":"tmp","quota":1048576}' >/dev/null
sleep 3
[ "$(api "$tmp/admin" DELETE /api/folders/tmp)" = 200 ] && ! sudo test -e "$tmp/w/tmp" && pass "empty folder deleted" || fail "delete empty"

# ----- stop, restart -----
docker logs $name 2>&1 | grep -i 'xff' | head -5 || true
start=$(date +%s); docker stop -t 30 $name >/dev/null; secs=$(( $(date +%s) - start ))
[ "$(docker inspect -f '{{.State.ExitCode}}' $name)" = 0 ] && [ $secs -lt 10 ] && pass "clean stop in ${secs}s" || fail "stop: ${secs}s"

docker start $name >/dev/null; wait_up || fail "no answer after restart"
[ "$(sudo sed -n 's/^admin.*: //p' "$tmp/cfg/first-passwords.txt")" = "$admin" ] && pass "config kept after restart" || fail "config rewritten"
curls -b "$tmp/sara" $url/api/me | grep -q '"papers"' && pass "users and session kept" || fail "state lost"
docker exec $name pkill -f copyparty.conf; sleep 25
[ "$(docker inspect -f '{{.State.Running}}' $name)" = false ] && pass "container stops when copyparty dies" || fail "still running"
docker start $name >/dev/null; wait_up || fail "no answer after restart"
docker exec $name pkill -f 'mds.py serve'; sleep 25
[ "$(docker inspect -f '{{.State.Running}}' $name)" = false ] && pass "container stops when the api dies" || fail "still running"

# ----- upgrade of a phase 1 installation -----
printf '[accounts]\n  admin: phase1-admin-pw\n  bak: phase1-bak-pw\n\n[/]\n  /w\n  accs:\n    rwmd: admin\n\n[/backup]\n  /w/backup\n  accs:\n    rwmd: admin\n    w: bak\n' > "$tmp/cfg1/users.conf"
echo keep-me > "$tmp/w1/old.txt"
docker run -d --name $old -e DOMAIN=localhost -p 8443:443 -v "$tmp/cfg1:/cfg" -v "$tmp/w1:/w" "$img" >/dev/null
name=$old
wait_up || fail "migrated container does not answer"
login "$tmp/admin1" admin phase1-admin-pw
[ "$(curls -b "$tmp/admin1" $url/f/old.txt)" = keep-me ] && pass "old admin password and files" || fail "migration"
is 201 "old bak password" -u "bak:phase1-bak-pw" -T "$tmp/f" $url/backup/new.txt
sudo test -f "$tmp/cfg1/users.conf.phase1" && ! sudo test -e "$tmp/cfg1/users.conf" && pass "old config kept as backup" || fail "backup"
echo "ALL PASS"
