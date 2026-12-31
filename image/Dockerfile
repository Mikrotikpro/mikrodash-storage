ARG BASE=ghcr.io/9001/copyparty-ac:1.20.29
ARG CADDY=docker.io/library/caddy:2.11.9-alpine

FROM ${CADDY} AS caddy

# HEIC (iPhone photos): pillow-heif, which copyparty picks up by itself. Fetched on
# the build machine, so no emulation is needed; there is no 32-bit ARM build of it.
FROM --platform=$BUILDPLATFORM ${CADDY} AS heif
ARG TARGETARCH
RUN set -eu; mkdir /out; \
    case "$TARGETARCH" in \
      arm64) path=30/ce/83f982cafdae4517098f8248682e94eb25c311475e7918737ef18525d49e; arch=aarch64; \
             sum=1a932911e5ed7742b40fba05aa3295c7335df3bff3e0a6ba01425efb2cb700a8 ;; \
      amd64) path=2b/4f/8fdc2a51019503f69728f369f5024b0650e5ee83c9c701280f24eea4f0a6; arch=x86_64; \
             sum=7f44978641c37aace820e7f58023335098133051c7a13ec6dbc5118b29724f59 ;; \
      *) exit 0 ;; \
    esac; \
    wget -qO /tmp/w.whl "https://files.pythonhosted.org/packages/$path/pillow_heif-1.9.0-cp314-cp314-musllinux_1_2_$arch.whl"; \
    echo "$sum  /tmp/w.whl" | sha256sum -c -; \
    unzip -q /tmp/w.whl -d /out

FROM ${BASE}
ARG VERSION=dev
ENV MDS_VERSION=${VERSION}
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY --from=heif /out/ /usr/lib/python3.14/site-packages/
COPY copyparty.conf Caddyfile /etc/mds/
COPY --chmod=755 start.sh /etc/mds/start.sh
COPY NOTICES.txt /etc/mds/
COPY service/*.py /etc/mds/service/
COPY web /etc/mds/web
LABEL org.opencontainers.image.title="mikrodash-storage" \
      org.opencontainers.image.description="Personal cloud storage for MikroTik routers (copyparty + Caddy)" \
      org.opencontainers.image.url="https://github.com/9001/copyparty" \
      org.opencontainers.image.source="https://github.com/Mikrotikpro/mikrodash-storage" \
      org.opencontainers.image.licenses="MIT AND Apache-2.0 AND GPL-3.0-or-later AND LGPL-3.0-or-later AND BSD-3-Clause AND OFL-1.1"
EXPOSE 80 443
ENTRYPOINT ["/bin/ash", "/etc/mds/start.sh"]
