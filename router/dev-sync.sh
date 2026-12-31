#!/usr/bin/env bash
# Test router only: push the committed web pages and service code in seconds, without a new image.
#   ROUTER=user@host PORT=22 KEY=~/.ssh/key router/dev-sync.sh [--restart]
# --restart is needed when image/service changed; web pages are served as they are.
# The router needs these two mounts once (then restart the container):
#   /container mounts add list=mdstorage src=/usb1/mdstorage/dev/web dst=/etc/mds/web mode=ro comment=mdstorage-dev
#   /container mounts add list=mdstorage src=/usb1/mdstorage/dev/service dst=/etc/mds/service mode=ro comment=mdstorage-dev
# While they exist, a new image does not change these two folders: sync again, or remove the mounts.
set -euo pipefail
: "${ROUTER:?}" "${KEY:?}"
port=${PORT:-22}
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/dev"
git -c core.autocrlf=false archive HEAD image/web image/service | tar -x -C "$tmp"
mv "$tmp/image/web" "$tmp/image/service" "$tmp/dev/"
scp -i "$KEY" -P "$port" -r -q "$tmp/dev" "$ROUTER:usb1/mdstorage/"
if [ "${1:-}" = --restart ]; then
	ssh -i "$KEY" -p "$port" "$ROUTER" '/container stop [find name=mdstorage]; :for i from=1 to=30 do={ :if ([/container get [find name=mdstorage] stopped] = true) do={ :set i 30 } else={ :delay 1s } }; /container start [find name=mdstorage]'
fi
echo "synced $(git rev-parse --short HEAD)"
