ARG BASE=ghcr.io/9001/copyparty-ac:1.20.29
ARG CADDY=docker.io/library/caddy:2.11.9-alpine

FROM ${CADDY} AS caddy

FROM ${BASE}
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY copyparty.conf Caddyfile /etc/mds/
COPY --chmod=755 start.sh /etc/mds/start.sh
COPY NOTICES.txt /etc/mds/
LABEL org.opencontainers.image.title="mikrodash-storage" \
      org.opencontainers.image.description="Personal cloud storage for MikroTik routers (copyparty + Caddy)" \
      org.opencontainers.image.url="https://github.com/9001/copyparty" \
      org.opencontainers.image.source="https://github.com/Mikrotikpro/mikrodash-storage" \
      org.opencontainers.image.licenses="MIT AND Apache-2.0 AND GPL-3.0-or-later"
EXPOSE 80 443
ENTRYPOINT ["/bin/ash", "/etc/mds/start.sh"]
