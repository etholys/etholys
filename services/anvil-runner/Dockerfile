# ANVIL runner — isolated git workspaces for the Lab coding agent (internal network only).
FROM node:20-bookworm

RUN apt-get update -y && apt-get install -y --no-install-recommends \
    ripgrep openssl ca-certificates procps less rsync \
  && rm -rf /var/lib/apt/lists/* \
  && useradd -m -u 10001 -s /bin/bash runner

WORKDIR /app
COPY package.json server.mjs preview.mjs preview-seed.cjs preview-fonts.cjs askpass.sh entrypoint.sh preview-entrypoint.sh ./
COPY lib ./lib
RUN chmod 755 /app/askpass.sh /app/entrypoint.sh /app/preview-entrypoint.sh

ENV NODE_ENV=production \
    PORT=8790 \
    ANVIL_RUNNER_DATA=/data

EXPOSE 8790
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8790/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/entrypoint.sh"]
