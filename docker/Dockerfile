# syntax=docker/dockerfile:1
#
# The official PortBee image, built from a signed release file (portbee-<version>.tar.gz) so it is
# an official build that accepts license keys. Built by `npm run docker` (scripts/release/docker.mjs);
# see README, "Docker".

ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE}

ARG VERSION
ARG IMAGE=portbee

# The tools PortBee's pages use: ping, traceroute, rsync (Data storage), openssl (HTTPS .pfx files).
# tini forwards docker stop to PortBee; setcap (libcap2-bin, which ping itself needs) lets the
# portbee user send ping and traceroute packets without being root.
RUN apt-get update \
 && apt-get install -y --no-install-recommends iputils-ping traceroute rsync openssl ca-certificates tini libcap2-bin \
 && setcap cap_net_raw+ep "$(readlink -f "$(command -v ping)")" \
 && setcap cap_net_raw+ep "$(readlink -f "$(command -v traceroute)")" \
 && rm -rf /var/lib/apt/lists/*

# PortBee runs as its own user, never as root (the start script hands over to it).
RUN groupadd --system --gid 10001 portbee \
 && useradd --system --uid 10001 --gid portbee --home-dir /opt/portbee --no-create-home --shell /usr/sbin/nologin portbee

WORKDIR /opt/portbee
# The signed release, unpacked as it is: one changed file in .output would make it unofficial.
ADD portbee-${VERSION}.tar.gz /opt/portbee/
COPY entrypoint.sh /usr/local/bin/portbee-entrypoint
COPY healthcheck.mjs /usr/local/lib/portbee-healthcheck.mjs
RUN chmod 755 /usr/local/bin/portbee-entrypoint \
 && mkdir -p /opt/portbee/data && chown portbee:portbee /opt/portbee/data && chmod 700 /opt/portbee/data

ENV NODE_ENV=production \
    PORTBEE_DOCKER=1 \
    PORTBEE_IMAGE=${IMAGE} \
    PORTBEE_VERSION=${VERSION}

# Everything PortBee keeps: accounts, devices, saved logins, backups, the license, certificates.
VOLUME ["/opt/portbee/data"]
EXPOSE 8080 8443

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "/usr/local/lib/portbee-healthcheck.mjs"]

LABEL org.opencontainers.image.title="PortBee" \
      org.opencontainers.image.description="Everyday network tools in one self-hosted page" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="Elastic-2.0"

ENTRYPOINT ["/usr/bin/tini", "--", "portbee-entrypoint"]
# The launcher starts PortBee again when Settings → Updates → Restart asks for it.
CMD ["node", "scripts/launcher.mjs"]
