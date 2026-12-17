#!/usr/bin/env bash
# Receptor mínimo para ANVIL Ship → Contabo.
# Uso (no VPS, atrás de Caddy/nginx com Basic/Bearer):
#   ANVIL_CONTABO_DEPLOY_SECRET=... bash scripts/anvil-contabo-deploy-webhook.sh
# Escuta :8791; body JSON { action: deploy-web, branch?, prUrl? }.
# Só dispara deploy web se Authorization: Bearer $SECRET.

set -eu
PORT="${ANVIL_WEBHOOK_PORT:-8791}"
SECRET="${ANVIL_CONTABO_DEPLOY_SECRET:-}"
ROOT="${ETHOLYS_ROOT:-/opt/etholys}"
LOG="${ANVIL_WEBHOOK_LOG:-/tmp/anvil-contabo-deploy.log}"

if [ -z "$SECRET" ]; then
  echo "Define ANVIL_CONTABO_DEPLOY_SECRET" >&2
  exit 1
fi

echo "ANVIL Contabo webhook on :$PORT (log $LOG)"
while true; do
  # socat/ncat style via bash /dev/tcp is fragile; prefer a tiny node if available
  if command -v node >/dev/null 2>&1; then
    node <<'NODE'
const http = require('http');
const { spawn } = require('child_process');
const PORT = Number(process.env.ANVIL_WEBHOOK_PORT || 8791);
const SECRET = process.env.ANVIL_CONTABO_DEPLOY_SECRET || '';
const ROOT = process.env.ETHOLYS_ROOT || '/opt/etholys';
const LOG = process.env.ANVIL_WEBHOOK_LOG || '/tmp/anvil-contabo-deploy.log';
const fs = require('fs');

function log(line) {
  const s = `[${new Date().toISOString()}] ${line}\n`;
  fs.appendFileSync(LOG, s);
  process.stdout.write(s);
}

http
  .createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405);
      res.end('POST only');
      return;
    }
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${SECRET}`) {
      res.writeHead(401);
      res.end('unauthorized');
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    let json = {};
    try {
      json = JSON.parse(body || '{}');
    } catch {
      /* ignore */
    }
    log(`request action=${json.action} branch=${json.branch || 'main'} pr=${json.prUrl || '-'}`);
    if (json.action && json.action !== 'deploy-web') {
      res.writeHead(400);
      res.end('unknown action');
      return;
    }
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, started: true }));

    const child = spawn('bash', [`${ROOT}/scripts/deploy-forge-web.sh`], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', fs.openSync(LOG, 'a'), fs.openSync(LOG, 'a')],
      env: process.env,
    });
    child.unref();
    log(`spawned deploy-forge-web.sh pid=${child.pid}`);
  })
  .listen(PORT, '127.0.0.1', () => log(`listening 127.0.0.1:${PORT}`));
NODE
    break
  else
    echo "Precisa de node no Contabo para este webhook MVP" >&2
    exit 1
  fi
done
