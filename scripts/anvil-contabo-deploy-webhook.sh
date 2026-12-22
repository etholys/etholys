#!/usr/bin/env bash
# Receptor mínimo para ANVIL Ship → Contabo.
# Uso (no VPS):
#   ANVIL_CONTABO_DEPLOY_SECRET=... bash scripts/anvil-contabo-deploy-webhook.sh
# Escuta 127.0.0.1:8791; body JSON { action: deploy-web|ping, branch?, prUrl? }.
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

export PORT SECRET ROOT LOG
echo "ANVIL Contabo webhook on :$PORT (log $LOG)"

if command -v python3 >/dev/null 2>&1; then
  exec python3 - <<'PY'
import json, os, subprocess, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT") or os.environ.get("ANVIL_WEBHOOK_PORT") or "8791")
SECRET = os.environ.get("SECRET") or os.environ.get("ANVIL_CONTABO_DEPLOY_SECRET") or ""
ROOT = os.environ.get("ROOT") or os.environ.get("ETHOLYS_ROOT") or "/opt/etholys"
LOG = os.environ.get("LOG") or os.environ.get("ANVIL_WEBHOOK_LOG") or "/tmp/anvil-contabo-deploy.log"

def log(line: str) -> None:
    from datetime import datetime, timezone
    s = f"[{datetime.now(timezone.utc).isoformat()}] {line}\n"
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(s)
    sys.stdout.write(s)
    sys.stdout.flush()

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return

    def _read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            return {}

    def do_POST(self):
        auth = self.headers.get("Authorization") or ""
        if auth != f"Bearer {SECRET}":
            self.send_response(401)
            self.end_headers()
            self.wfile.write(b"unauthorized")
            return
        data = self._read_json()
        action = data.get("action")
        branch = data.get("branch") or "main"
        pr = data.get("prUrl") or "-"
        log(f"request action={action} branch={branch} pr={pr}")
        if action in ("ping", "health"):
            body = json.dumps({"ok": True, "service": "anvil-contabo-deploy"}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if action and action != "deploy-web":
            self.send_response(400)
            self.end_headers()
            self.wfile.write(b"unknown action")
            return
        body = json.dumps({"ok": True, "started": True}).encode()
        self.send_response(202)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        script = os.path.join(ROOT, "scripts", "deploy-forge-web.sh")
        with open(LOG, "a", encoding="utf-8") as logf:
            proc = subprocess.Popen(
                ["bash", script],
                cwd=ROOT,
                stdout=logf,
                stderr=logf,
                start_new_session=True,
                env=os.environ.copy(),
            )
        log(f"spawned deploy-forge-web.sh pid={proc.pid}")

# 0.0.0.0 so Docker (host.docker.internal) can reach it; keep port closed on public firewall.
httpd = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
log(f"listening 0.0.0.0:{PORT} (python3)")
httpd.serve_forever()
PY
fi

if command -v node >/dev/null 2>&1; then
  exec node <<'NODE'
const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = Number(process.env.PORT || process.env.ANVIL_WEBHOOK_PORT || 8791);
const SECRET = process.env.SECRET || process.env.ANVIL_CONTABO_DEPLOY_SECRET || '';
const ROOT = process.env.ROOT || process.env.ETHOLYS_ROOT || '/opt/etholys';
const LOG = process.env.LOG || process.env.ANVIL_WEBHOOK_LOG || '/tmp/anvil-contabo-deploy.log';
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
    if (json.action === 'ping' || json.action === 'health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'anvil-contabo-deploy' }));
      return;
    }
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
  .listen(PORT, '0.0.0.0', () => log(`listening 0.0.0.0:${PORT} (node)`));
NODE
fi

echo "Precisa de python3 ou node no Contabo para este webhook MVP" >&2
exit 1
