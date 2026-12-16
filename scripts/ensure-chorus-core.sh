#!/bin/bash
# Garante o núcleo de vídeo CHORUS (web + prosody + focus + jvb).
# Pensado para cron a cada 2–5 min e para chamar no fim de recuperações OOM.
# NÃO faz rebuild — só `docker compose up -d` dos serviços em falta.
set -eu

JITSI_DIR="${JITSI_DIR:-/opt/jitsi-docker}"
LOG_TAG="[ensure-chorus-core]"

need=()
for c in jitsi-docker-web-1 jitsi-docker-prosody-1 jitsi-docker-jicofo-1 jitsi-docker-jvb-1; do
  if ! docker ps --format '{{.Names}}' | grep -qx "$c"; then
    need+=("$c")
  fi
done

# Coturn is optional but must stay up once enabled (institutional AV relay).
coturn_needed=0
if [ -f "${JITSI_DIR}/coturn.yml" ] && [ -f "${JITSI_DIR}/coturn/turnserver.conf" ]; then
  if ! docker ps --format '{{.Names}}' | grep -qx 'jitsi-docker-coturn-1'; then
    coturn_needed=1
  fi
fi

if [ "${#need[@]}" -eq 0 ] && [ "${coturn_needed}" = "0" ]; then
  # Focus a correr mas sem health HTTP — ok; só reportamos se o compose faltar.
  exit 0
fi

if [ "${#need[@]}" -gt 0 ]; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) ${LOG_TAG} missing: ${need[*]}"
fi
if [ "${coturn_needed}" = "1" ]; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) ${LOG_TAG} missing: jitsi-docker-coturn-1"
fi

if [ ! -f "${JITSI_DIR}/docker-compose.yml" ]; then
  echo "${LOG_TAG} ERROR: ${JITSI_DIR}/docker-compose.yml not found" >&2
  exit 1
fi

cd "${JITSI_DIR}"
# Nomes de serviço compose (não os nomes dos contentores).
if [ "${#need[@]}" -gt 0 ]; then
  docker compose up -d web prosody jicofo jvb
fi
if [ "${coturn_needed}" = "1" ]; then
  COTURN_CONF_DIR="${COTURN_CONF_DIR:-${JITSI_DIR}/coturn}" docker compose -f coturn.yml up -d
fi

sleep 4

if ! docker ps --format '{{.Names}}' | grep -qx 'jitsi-docker-jicofo-1'; then
  echo "${LOG_TAG} ERROR: jitsi-docker-jicofo-1 still down after up -d" >&2
  docker ps --filter name=jitsi-docker --format 'table {{.Names}}\t{{.Status}}' || true
  exit 2
fi

echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) ${LOG_TAG} OK — focus restored"
docker ps --filter name=jitsi-docker --format 'table {{.Names}}\t{{.Status}}' || true
