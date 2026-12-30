#!/usr/bin/env bash
# Smoke test of the built image:  tests/smoke.sh IMAGE
set -euo pipefail
img=$1; name=mds-smoke; tmp=$(mktemp -d); mkdir -p "$tmp/cfg" "$tmp/w"
trap 'docker rm -f $name >/dev/null 2>&1 || true' EXIT
pass() { echo "PASS $*"; }
fail() { echo "FAIL $*"; docker logs $name | tail -60; exit 1; }
code() { curl -sk -o /dev/null -w '%{http_code}' --resolve localhost:8443:127.0.0.1 "$@"; }
url=https://localhost:8443

docker run -d --name $name -e DOMAIN=localhost -p 8443:443 -v "$tmp/cfg:/cfg" -v "$tmp/w:/w" "$img" >/dev/null
for i in $(seq 60); do [ "$(code $url/ || true)" != 000 ] && break; sleep 3; done
[ "$(code $url/)" != 000 ] && pass "https answers" || fail "no https"

sudo cat "$tmp/cfg/first-passwords.txt" > "$tmp/pw"
admin=$(sed -n 's/^admin.*: //p' "$tmp/pw"); bak=$(sed -n 's/^bak.*: //p' "$tmp/pw")
[ ${#admin} = 16 ] && [ ${#bak} = 16 ] && [ "$admin" != "$bak" ] && pass "random passwords" || fail "passwords"
! docker logs $name 2>&1 | grep -q -e "$admin" -e "$bak" && pass "passwords not in the log" || fail "password in log"

echo original > "$tmp/f"; echo changed > "$tmp/g"
c=$(code -u "bak:$bak" -T "$tmp/f" $url/backup/f.txt); [ "$c" = 201 ] && pass "bak uploads" || fail "upload $c"
code -u "bak:$bak" -T "$tmp/g" $url/backup/f.txt >/dev/null
code -u "bak:$bak" -X DELETE $url/backup/f.txt >/dev/null
got=$(curl -sk -u "admin:$admin" $url/backup/f.txt); [ "$got" = original ] && pass "bak cannot change or delete" || fail "file changed: $got"
c=$(code $url/backup/f.txt); [ "$c" != 200 ] && pass "no anonymous read ($c)" || fail "anonymous read"
curl -sk -u "admin:$admin" $url/ | grep -q "$(docker exec $name hostname)" && fail "container hostname shown" || pass "hostname hidden"

docker logs $name 2>&1 | grep -q -i 'xff' && docker logs $name 2>&1 | grep -i 'xff' | head -5 || true
start=$(date +%s); docker stop -t 30 $name >/dev/null; secs=$(( $(date +%s) - start ))
[ "$(docker inspect -f '{{.State.ExitCode}}' $name)" = 0 ] && [ $secs -lt 10 ] && pass "clean stop in ${secs}s" || fail "stop: ${secs}s"

docker start $name >/dev/null; sleep 20
sudo cmp -s <(sudo sed -n 's/^admin.*: //p' "$tmp/cfg/first-passwords.txt") <(echo "$admin") && pass "config kept after restart" || fail "config rewritten"
docker exec $name pkill -f copyparty.conf; sleep 25
[ "$(docker inspect -f '{{.State.Running}}' $name)" = false ] && pass "container stops when a service dies" || fail "still running"
echo "ALL PASS"
