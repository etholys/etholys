#!/bin/bash
# Enable Coturn (TURN/TURNS) for CHORUS on Contabo.
# Generates credentials ON THE SERVER only — never prints the secret.
# Wires Prosody TURN_* env so clients receive relay candidates via XMPP.
#
# Usage (root on Contabo):
#   bash /opt/etholys/scripts/enable-chorus-turn.sh
set -eu

JITSI_DIR="${JITSI_DIR:-/opt/jitsi-docker}"
ETHOLYS_ROOT="${ETHOLYS_ROOT:-/opt/etholys}"
COTURN_DIR="${COTURN_CONF_DIR:-${JITSI_DIR}/coturn}"
DOMAIN="${JITSI_DOMAIN:-meet.etholys.com}"
SERVER_IP="${SERVER_IP:-$(curl -sf --max-time 5 ifconfig.me 2>/dev/null || true)}"
SERVER_IP="${SERVER_IP:-84.247.187.155}"
RELAY_MIN="${TURN_RELAY_MIN:-49152}"
RELAY_MAX="${TURN_RELAY_MAX:-49300}"
TURN_PORT="${TURN_PORT:-3478}"
TURNS_PORT="${TURNS_PORT:-5349}"
CADDY_CONTAINER="${CADDY_CONTAINER:-etholys-caddy-prod}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root on Contabo." >&2
  exit 1
fi

if [ ! -f "${JITSI_DIR}/.env" ]; then
  echo "ERROR: ${JITSI_DIR}/.env missing" >&2
  exit 1
fi

set_env() {
  local key="$1" val="$2" file="${3:-${JITSI_DIR}/.env}"
  if grep -q "^${key}=" "$file"; then
    # Avoid leaking val into process list via sed -i with shell expansion in logs:
    # write via awk.
    awk -v k="$key" -v v="$val" 'BEGIN{FS=OFS="="} $1==k{$0=k"="v} {print}' "$file" >"${file}.tmp"
    mv "${file}.tmp" "$file"
  else
    printf '%s=%s\n' "$key" "$val" >>"$file"
  fi
}

echo "=== CHORUS TURN / Coturn enable ==="
echo "  DOMAIN    = ${DOMAIN}"
echo "  SERVER_IP = ${SERVER_IP}"
echo "  COTURN    = ${COTURN_DIR}"
echo "  ports     = ${TURN_PORT}/udp+tcp  ${TURNS_PORT}/tcp  relay ${RELAY_MIN}-${RELAY_MAX}/udp"

mkdir -p "${COTURN_DIR}/certs"

# Reuse existing secret if already set; otherwise generate once.
EXISTING_SECRET="$(grep -E '^TURN_CREDENTIALS=' "${JITSI_DIR}/.env" 2>/dev/null | cut -d= -f2- || true)"
if [ -n "${EXISTING_SECRET}" ]; then
  TURN_SECRET="${EXISTING_SECRET}"
  echo "==> Reusing existing TURN_CREDENTIALS (redacted)"
else
  TURN_SECRET="$(openssl rand -hex 32)"
  echo "==> Generated new TURN_CREDENTIALS (stored in ${JITSI_DIR}/.env only)"
fi

# Sync TLS certs from Caddy for TURNS (5349) when available.
HAS_TLS=0
if docker ps --format '{{.Names}}' | grep -qx "${CADDY_CONTAINER}"; then
  CERT_BASE="/data/caddy/certificates/acme-acme-v02.api.letsencrypt.org-directory/${DOMAIN}"
  # Path may use acme-v02… directory name — probe.
  REMOTE_CRT="$(docker exec "${CADDY_CONTAINER}" sh -c "find /data/caddy/certificates -path '*/${DOMAIN}/${DOMAIN}.crt' 2>/dev/null | head -1" || true)"
  REMOTE_KEY="$(docker exec "${CADDY_CONTAINER}" sh -c "find /data/caddy/certificates -path '*/${DOMAIN}/${DOMAIN}.key' 2>/dev/null | head -1" || true)"
  if [ -n "${REMOTE_CRT}" ] && [ -n "${REMOTE_KEY}" ]; then
    docker cp "${CADDY_CONTAINER}:${REMOTE_CRT}" "${COTURN_DIR}/certs/fullchain.pem"
    docker cp "${CADDY_CONTAINER}:${REMOTE_KEY}" "${COTURN_DIR}/certs/privkey.pem"
    # Coturn drops privileges and must read these files (secret stays on server disk only).
    chmod 644 "${COTURN_DIR}/certs/fullchain.pem" "${COTURN_DIR}/certs/privkey.pem"
    HAS_TLS=1
    echo "==> TURNS certs synced from Caddy for ${DOMAIN}"
  else
    echo "==> WARN: meet certs not found in Caddy — enabling TURN without TLS (3478 only)"
  fi
else
  echo "==> WARN: ${CADDY_CONTAINER} not running — enabling TURN without TLS"
fi

# Write coturn conf (secret only on server disk; mode 644 so coturn user can read).
umask 022
{
  echo "listening-port=${TURN_PORT}"
  if [ "${HAS_TLS}" = "1" ]; then
    echo "tls-listening-port=${TURNS_PORT}"
  fi
  echo "fingerprint"
  # Prosody XEP-0215 uses TURN REST (shared secret) — not long-term user/pass.
  echo "use-auth-secret"
  echo "static-auth-secret=${TURN_SECRET}"
  echo "realm=${DOMAIN}"
  echo "server-name=${DOMAIN}"
  echo "external-ip=${SERVER_IP}"
  echo "listening-ip=0.0.0.0"
  echo "relay-ip=${SERVER_IP}"
  echo "min-port=${RELAY_MIN}"
  echo "max-port=${RELAY_MAX}"
  echo "no-multicast-peers"
  echo "no-cli"
  echo "no-tlsv1"
  echo "no-tlsv1_1"
  echo "verbose"
  if [ "${HAS_TLS}" = "1" ]; then
    echo "cert=/etc/coturn/certs/fullchain.pem"
    echo "pkey=/etc/coturn/certs/privkey.pem"
  fi
  # Block only loopback / link-local as peers; allow relay to public media IP.
  echo "denied-peer-ip=0.0.0.0-0.255.255.255"
  echo "denied-peer-ip=127.0.0.0-127.255.255.255"
  echo "denied-peer-ip=169.254.0.0-169.254.255.255"
  echo "allowed-peer-ip=${SERVER_IP}"
} >"${COTURN_DIR}/turnserver.conf"
chmod 644 "${COTURN_DIR}/turnserver.conf"
echo "==> Wrote ${COTURN_DIR}/turnserver.conf (secret redacted from logs)"

# Wire Prosody native TURN env (XEP-0215 → client iceServers).
set_env TURN_CREDENTIALS "${TURN_SECRET}"
set_env TURN_HOST "${DOMAIN}"
set_env TURN_PORT "${TURN_PORT}"
set_env TURN_TRANSPORT "udp,tcp"
set_env TURN_TTL "86400"
set_env STUN_HOST "${DOMAIN}"
set_env STUN_PORT "${TURN_PORT}"
if [ "${HAS_TLS}" = "1" ]; then
  set_env TURNS_HOST "${DOMAIN}"
  set_env TURNS_PORT "${TURNS_PORT}"
else
  # Clear TURNS if no certs
  if grep -q '^TURNS_HOST=' "${JITSI_DIR}/.env"; then
    set_env TURNS_HOST ""
  fi
fi
echo "==> Prosody TURN_* / STUN_* written to ${JITSI_DIR}/.env (values redacted)"

# Firewall
if command -v ufw >/dev/null 2>&1; then
  ufw allow "${TURN_PORT}/udp" comment 'CHORUS TURN' || true
  ufw allow "${TURN_PORT}/tcp" comment 'CHORUS TURN tcp' || true
  if [ "${HAS_TLS}" = "1" ]; then
    ufw allow "${TURNS_PORT}/tcp" comment 'CHORUS TURNS tls' || true
  fi
  ufw allow "${RELAY_MIN}:${RELAY_MAX}/udp" comment 'CHORUS TURN relay' || true
  echo "==> UFW rules for TURN/TURNS/relay applied"
fi

# Ensure coturn compose overlay is available next to docker-jitsi-meet.
COTURN_COMPOSE="${JITSI_DIR}/coturn.yml"
if [ -f "${ETHOLYS_ROOT}/infra/jitsi/coturn.yml" ]; then
  cp -f "${ETHOLYS_ROOT}/infra/jitsi/coturn.yml" "${COTURN_COMPOSE}"
fi
if [ ! -f "${COTURN_COMPOSE}" ]; then
  echo "ERROR: ${COTURN_COMPOSE} missing — pull ethorys repo first" >&2
  exit 1
fi

echo "==> Pull + start Coturn (host network)"
cd "${JITSI_DIR}"
export COTURN_CONF_DIR="${COTURN_DIR}"
docker compose -f coturn.yml pull
docker compose -f coturn.yml up -d

echo "==> Recreate Prosody so external_services picks up TURN_*"
# Keep branding overlay if present.
COMPOSE_ARGS=(-f docker-compose.yml)
if [ -f docker-compose.etholys.yml ]; then
  COMPOSE_ARGS+=(-f docker-compose.etholys.yml)
fi
docker compose "${COMPOSE_ARGS[@]}" up -d --force-recreate prosody
# web does not need recreate for Prosody XEP-0215, but refresh if branding overlay listed.
docker compose "${COMPOSE_ARGS[@]}" up -d web jicofo jvb

sleep 5

echo "==> Verify listeners"
ss -ulnp | grep -E ":${TURN_PORT}|:${RELAY_MIN}" || true
ss -tlnp | grep -E ":${TURN_PORT}|:${TURNS_PORT}" || true
docker ps --filter name=coturn --format 'table {{.Names}}\t{{.Status}}' || true

echo "==> Prosody external_services (secrets redacted)"
docker exec jitsi-docker-prosody-1 sh -c \
  'grep -nE "external_service|type = \"turn|type = \"turns|type = \"stun|host =|port =|transport" /config/prosody.cfg.lua 2>/dev/null | sed -E "s/(secret|password)[^,]*/\1=***/gi" | head -60' \
  || true

echo "==> Coturn log (no secrets expected)"
docker logs --tail 30 jitsi-docker-coturn-1 2>&1 | sed -E 's/static-auth-secret=.*/static-auth-secret=***/' || true

echo "==> external_api smoke"
curl -sfI "https://${DOMAIN}/external_api.js" | head -5 || curl -sfI "http://127.0.0.1:8000/external_api.js" | head -5 || true

echo "==> Core containers"
docker ps --filter name=jitsi-docker --format 'table {{.Names}}\t{{.Status}}'

echo ""
echo "OK — TURN enabled. Institutions that still block media should allow:"
echo "  UDP ${TURN_PORT}, TCP ${TURN_PORT}, TCP ${TURNS_PORT} (TLS), UDP ${RELAY_MIN}-${RELAY_MAX},"
echo "  plus UDP 10000 (direct media) and TCP 443 to ${DOMAIN}."
echo "Secret lives only in ${JITSI_DIR}/.env and ${COTURN_DIR}/turnserver.conf — do not commit."
