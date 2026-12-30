#!/bin/ash
# MikroDash Storage: runs Caddy (TLS) and copyparty. If one stops, the container stops.
set -eu

die() { echo "mdstorage: $*" >&2; exit 1; }

[ -n "${DOMAIN:-}" ] || die "DOMAIN is not set"
case "$DOMAIN" in
	*[!A-Za-z0-9.-]*) die "DOMAIN may contain only letters, digits, dot and dash" ;;
esac

# optional: another ACME directory, e.g. the Let's Encrypt staging one for tests
MDS_ACME_OPTION=""
[ -z "${ACME_CA:-}" ] || MDS_ACME_OPTION="acme_ca $ACME_CA"
export MDS_ACME_OPTION

export XDG_DATA_HOME=/cfg/caddy/data XDG_CONFIG_HOME=/cfg
mkdir -p /cfg /w/backup

random_password() { head -c 512 /dev/urandom | tr -dc 'a-km-z2-9' | head -c 16; }

# first run only; an existing users.conf is never touched
if [ ! -e /cfg/users.conf ]; then
	admin_pw=$(random_password)
	bak_pw=$(random_password)
	umask 077
	cat > /cfg/users.conf.new <<-EOF
	[accounts]
	  admin: $admin_pw
	  bak: $bak_pw

	[/]
	  /w
	  accs:
	    rwmd: admin

	[/backup]
	  /w/backup
	  accs:
	    rwmd: admin
	    w: bak
	EOF
	cat > /cfg/first-passwords.txt <<-EOF
	MikroDash Storage - passwords created on first start
	address: https://$DOMAIN
	admin (full access): $admin_pw
	bak (upload only, to /backup/): $bak_pw
	Write these down, then delete this file.
	EOF
	mv /cfg/users.conf.new /cfg/users.conf
	echo "mdstorage: first start, passwords are in first-passwords.txt in the config folder"
fi

caddy run --config /etc/mds/Caddyfile --adapter caddyfile &
caddy_pid=$!
/bin/ash /z/cpp.sh -c /etc/mds/copyparty.conf &
cp_pid=$!

stopping=0
trap 'stopping=1' TERM INT

while [ $stopping = 0 ] && kill -0 $caddy_pid 2>/dev/null && kill -0 $cp_pid 2>/dev/null; do
	sleep 5 &
	wait $! || true
done

kill -TERM $caddy_pid $cp_pid 2>/dev/null || true
wait $caddy_pid $cp_pid 2>/dev/null || true
[ $stopping = 1 ] && exit 0
die "a service stopped unexpectedly"
