#!/bin/ash
# MikroDash Storage: runs Caddy (TLS), copyparty and the API service. If one stops, the container stops.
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

export XDG_DATA_HOME=/cfg/caddy/data XDG_CONFIG_HOME=/cfg PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
mkdir -p /cfg /w/backup

# first start or phase 1 migration, and the copyparty config; must finish before copyparty starts
python3 /etc/mds/service/mds.py init || die "could not prepare the configuration"

# copyparty prints posted JSON, which for a new share link includes its password
rm -f /tmp/cp.log && mkfifo /tmp/cp.log
while IFS= read -r line; do
	case $line in *" json="*"'pw'"*) line="${line%% json=*} json=(hidden)" ;; esac
	printf '%s\n' "$line"
done < /tmp/cp.log &

caddy run --config /etc/mds/Caddyfile --adapter caddyfile &
caddy_pid=$!
/bin/ash /z/cpp.sh -c /etc/mds/copyparty.conf > /tmp/cp.log 2>&1 &
cp_pid=$!
python3 /etc/mds/service/mds.py serve &
api_pid=$!

stopping=0
trap 'stopping=1' TERM INT

while [ $stopping = 0 ] && kill -0 $caddy_pid 2>/dev/null && kill -0 $cp_pid 2>/dev/null && kill -0 $api_pid 2>/dev/null; do
	sleep 5 &
	wait $! || true
done

kill -TERM $caddy_pid $cp_pid $api_pid 2>/dev/null || true
wait $caddy_pid $cp_pid $api_pid 2>/dev/null || true
[ $stopping = 1 ] && exit 0
die "a service stopped unexpectedly"
