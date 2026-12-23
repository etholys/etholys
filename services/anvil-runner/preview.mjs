// ANVIL live preview — runs `next dev` for ONE session workspace at a time against a disposable
// staging Postgres, behind a signed-cookie gate. Control API (bearer) on :8792, gated proxy on :3100.
// Only on internal Docker networks: no internet egress, no route to the production database.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { isValidWorkspaceId, capOutput } from './lib/paths.mjs';
import { lockKey, schemaSha } from './lib/deps.mjs';
import {
  isPreviewNoise,
  parseCookies,
  rewriteLocation,
  rewriteSetCookie,
  safeNextPath,
  signGateToken,
  stripCookie,
  verifyGateToken,
} from './lib/gate.mjs';

const VERSION = '1.1.0';
const CONTROL_PORT = Number(process.env.ANVIL_PREVIEW_CONTROL_PORT || 8792);
const PROXY_PORT = Number(process.env.ANVIL_PREVIEW_PROXY_PORT || 3100);
const APP_PORT = 3101;
const DATA = process.env.ANVIL_RUNNER_DATA || '/data';
const WS = path.join(DATA, 'ws');
const CACHE = path.join(DATA, 'cache');
const HOME_DIR = path.join(DATA, 'home-preview');
const PUBLIC_ORIGIN = (process.env.ANVIL_PREVIEW_PUBLIC_ORIGIN || 'http://localhost:3100').replace(/\/+$/, '');
const FRAME_ANCESTORS = process.env.ANVIL_PREVIEW_FRAME_ANCESTORS || '';
const DATABASE_URL = process.env.ANVIL_PREVIEW_DATABASE_URL || 'postgresql://preview@anvil-preview-db:5432/etholys_preview';
const IDLE_MS = Math.max(60_000, Number(process.env.ANVIL_PREVIEW_IDLE_MIN || 20) * 60_000);
const MIN_HOST_AVAIL_MB = Number(process.env.ANVIL_PREVIEW_MIN_HOST_AVAIL_MB || 900);
const NODE_HEAP_MB = Number(process.env.ANVIL_PREVIEW_NODE_HEAP_MB || 2304);
const LOGIN_EMAIL = process.env.ANVIL_PREVIEW_LOGIN_EMAIL || 'preview@anvil.etholys.dev';
const LOGIN_PASSWORD = crypto.randomBytes(9).toString('base64url');
const NEXTAUTH_SECRET = crypto.randomBytes(32).toString('hex');
const COOKIE = '__anvil_pv';
const COOKIE_TTL_SEC = 8 * 3600;

function loadSecret(file, envName) {
  const f = path.join('/run/anvil-secrets', file);
  let v = '';
  try {
    v = fs.readFileSync(f, 'utf8').trim();
    try {
      fs.unlinkSync(f);
    } catch {
      /* read-only */
    }
  } catch {
    /* dev mode */
  }
  if (!v) v = (process.env[envName] || '').trim();
  delete process.env[envName];
  return v;
}

const SECRET = loadSecret('preview_secret', 'ANVIL_PREVIEW_SECRET');
if (!SECRET || SECRET.length < 24) {
  console.error('[anvil-preview] ANVIL_PREVIEW_SECRET missing or too short (min 24 chars)');
  process.exit(1);
}
fs.mkdirSync(HOME_DIR, { recursive: true });

// ---- state ------------------------------------------------------------------------
const state = {
  phase: 'idle', // idle | preparing | starting | running | error
  workspaceId: null,
  generation: 0,
  startedAt: null,
  readyAt: null,
  lastActivityAt: null,
  stopReason: null,
  error: null,
  child: null,
  log: [],
  app: null, // apps/web dir of the running workspace
  loginUserId: null, // seeded preview user (auto-login)
};

const PUBLIC_HTTPS = PUBLIC_ORIGIN.startsWith('https://');
const SESSION_COOKIE = `${PUBLIC_HTTPS ? '__Secure-' : ''}next-auth.session-token`;

/** NextAuth session JWT for the seeded preview user, encoded with the workspace's own next-auth. */
async function mintPreviewSession() {
  if (!state.app || !state.loginUserId) return null;
  try {
    const req = createRequire(path.join(state.app, 'package.json'));
    const { encode } = req('next-auth/jwt');
    return await encode({
      secret: NEXTAUTH_SECRET,
      maxAge: COOKIE_TTL_SEC,
      token: { sub: state.loginUserId, id: state.loginUserId, email: LOGIN_EMAIL, name: 'ANVIL Preview', role: 'ADMIN', locale: 'pt' },
    });
  } catch (e) {
    log(`auto-login unavailable: ${e?.message || e}`);
    return null;
  }
}

function log(line) {
  const ts = new Date().toISOString().slice(11, 19);
  for (const l of String(line).split('\n')) {
    if (!l.trim()) continue;
    state.log.push(`${ts} ${l.slice(0, 600)}`);
  }
  if (state.log.length > 500) state.log.splice(0, state.log.length - 500);
}

function previewEnv(extra = {}) {
  return {
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: HOME_DIR,
    LANG: 'C.UTF-8',
    TERM: 'dumb',
    FORCE_COLOR: '0',
    NEXT_TELEMETRY_DISABLED: '1',
    npm_config_update_notifier: 'false',
    ...extra,
  };
}

function run(cmd, args, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env || previewEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: -1, out: String(e?.message || e) });
      return;
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }, timeoutMs);
    const onData = (d) => {
      out += d;
      if (out.length > 200_000) out = out.slice(-100_000);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => (out += String(e?.message || e)));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, out });
    });
  });
}

function hostMemAvailableMb() {
  try {
    const m = fs.readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:\s+(\d+)/);
    return m ? Math.round(Number(m[1]) / 1024) : null;
  } catch {
    return null;
  }
}

function containerMemMb() {
  for (const f of ['/sys/fs/cgroup/memory.current', '/sys/fs/cgroup/memory/memory.usage_in_bytes']) {
    try {
      return Math.round(Number(fs.readFileSync(f, 'utf8').trim()) / 1048576);
    } catch {
      /* next */
    }
  }
  return null;
}

function statusView() {
  const errors = state.log.filter((l) => /error|failed|⨯|unhandled|cannot find/i.test(l) && !isPreviewNoise(l)).slice(-25);
  return {
    phase: state.phase,
    workspaceId: state.workspaceId,
    startedAt: state.startedAt,
    readyAt: state.readyAt,
    lastActivityAt: state.lastActivityAt,
    idleTimeoutMin: Math.round(IDLE_MS / 60_000),
    stopReason: state.stopReason,
    error: state.error,
    publicOrigin: PUBLIC_ORIGIN,
    login: { email: LOGIN_EMAIL, password: LOGIN_PASSWORD },
    memory: { hostAvailableMb: hostMemAvailableMb(), containerMb: containerMemMb(), minHostAvailableMb: MIN_HOST_AVAIL_MB },
    errors,
    logTail: state.log.slice(-80).join('\n'),
  };
}

// ---- lifecycle -----------------------------------------------------------------------
async function killChild() {
  const child = state.child;
  state.child = null;
  if (!child || child.exitCode !== null) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    /* gone */
  }
  await new Promise((r) => {
    const t = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
      r();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(t);
      r();
    });
  });
}

async function stopPreview(reason) {
  state.generation += 1;
  const was = state.phase;
  await killChild();
  if (was !== 'idle') log(`stopped (${reason})`);
  state.phase = 'idle';
  state.stopReason = reason;
  state.readyAt = null;
  return statusView();
}

async function readMeta(id) {
  const meta = JSON.parse(await fsp.readFile(path.join(WS, `${id}.json`), 'utf8'));
  const dir = path.join(WS, id);
  if (!fs.existsSync(path.join(dir, '.git'))) throw Object.assign(new Error('workspace not found'), { status: 404 });
  return { meta, dir, app: path.join(dir, meta.depsDir || 'apps/web') };
}

async function ensureNodeModules(app, depsRoot) {
  const link = path.join(app, 'node_modules');
  const target = path.join(depsRoot, 'node_modules');
  try {
    if ((await fsp.readlink(link)) === target) return;
    await fsp.unlink(link);
  } catch {
    if (fs.existsSync(link)) return;
  }
  await fsp.symlink(target, link);
}

function waitForPort(port, timeoutMs, gen) {
  const started = Date.now();
  return new Promise((resolve) => {
    const tryOnce = () => {
      if (gen !== state.generation) return resolve(false);
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => {
        s.destroy();
        resolve(true);
      });
      s.once('error', () => {
        s.destroy();
        if (Date.now() - started > timeoutMs) resolve(false);
        else setTimeout(tryOnce, 1000);
      });
    };
    tryOnce();
  });
}

async function startPreview(id, opts = {}) {
  if (!isValidWorkspaceId(id)) throw Object.assign(new Error('invalid workspaceId'), { status: 400 });
  if (state.workspaceId === id && ['preparing', 'starting', 'running'].includes(state.phase) && !opts.restart) {
    return statusView();
  }
  const avail = hostMemAvailableMb();
  if (avail !== null && avail < MIN_HOST_AVAIL_MB + 1200) {
    throw Object.assign(
      new Error(`host memory too low to start a preview (${avail} MB available; need ~${MIN_HOST_AVAIL_MB + 1200} MB). Try again after the current build/verify.`),
      { status: 503 },
    );
  }
  const { meta, app } = await readMeta(id);
  const key = lockKey(path.join(app, 'package-lock.json'));
  const depsRoot = key ? path.join(CACHE, 'deps', key) : null;
  if (!depsRoot || !fs.existsSync(path.join(depsRoot, '.ready'))) {
    throw Object.assign(new Error('dependencies not ready for this workspace — run verify (installs deps) first'), { status: 409 });
  }

  await stopPreview(state.workspaceId === id ? 'restart' : 'switched session');
  const gen = state.generation;
  state.workspaceId = id;
  state.phase = 'preparing';
  state.startedAt = new Date().toISOString();
  state.lastActivityAt = Date.now();
  state.stopReason = null;
  state.error = null;
  state.log = [];
  state.app = app;
  state.loginUserId = null;
  log(`preview ${id} (${meta.branch}) — preparing`);

  (async () => {
    const env = previewEnv({ DATABASE_URL, NODE_OPTIONS: '--max-old-space-size=1024' });
    await ensureNodeModules(app, depsRoot);
    const prismaCli = path.join(depsRoot, 'node_modules', 'prisma', 'build', 'index.js');
    const wsSchema = path.join(app, 'prisma', 'schema.prisma');
    if (fs.existsSync(wsSchema)) {
      const want = schemaSha(wsSchema);
      const have = await fsp.readFile(path.join(depsRoot, '.prisma-schema-sha'), 'utf8').catch(() => '');
      if (want && want !== have) {
        log('prisma generate (workspace schema changed)');
        const g = await run('node', [prismaCli, 'generate', '--schema', wsSchema], { cwd: depsRoot, env, timeoutMs: 300_000 });
        if (g.code !== 0) throw new Error(`prisma generate failed\n${g.out.slice(-1500)}`);
        await fsp.writeFile(path.join(depsRoot, '.prisma-schema-sha'), want);
      }
      if (gen !== state.generation) return;
      log('syncing staging database schema (prisma db push)');
      let pushed = null;
      for (let i = 0; i < 6 && gen === state.generation; i++) {
        const args = [prismaCli, 'db', 'push', '--skip-generate', '--accept-data-loss', '--schema', wsSchema];
        if (opts.resetDb && i === 0) args.push('--force-reset');
        pushed = await run('node', args, { cwd: app, env, timeoutMs: 300_000 });
        if (pushed.code === 0) break;
        if (!/P1001|Can't reach database|ECONNREFUSED|starting up/i.test(pushed.out)) break;
        await new Promise((r) => setTimeout(r, 3000));
      }
      if (!pushed || pushed.code !== 0) throw new Error(`prisma db push failed\n${(pushed?.out || '').slice(-2000)}`);
      if (gen !== state.generation) return;
      log('seeding preview login + demo company');
      const s = await run('node', ['/app/preview-seed.cjs'], {
        cwd: app,
        env: { ...env, NODE_PATH: path.join(app, 'node_modules'), PREVIEW_EMAIL: LOGIN_EMAIL, PREVIEW_PASSWORD: LOGIN_PASSWORD },
        timeoutMs: 120_000,
      });
      log(s.out.slice(-800));
      state.loginUserId = (s.out.match(/ANVIL_PREVIEW_USER_ID=(\S+)/) || [])[1] || null;
      if (s.code !== 0) log('seed failed (preview continues without demo login)');
    }
    if (gen !== state.generation) return;

    state.phase = 'starting';
    log('starting next dev');
    const nextBin = path.join(app, 'node_modules', 'next', 'dist', 'bin', 'next');
    const child = spawn('node', [nextBin, 'dev', '-p', String(APP_PORT), '-H', '127.0.0.1'], {
      cwd: app,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: previewEnv({
        DATABASE_URL,
        NEXTAUTH_URL: PUBLIC_ORIGIN,
        NEXTAUTH_SECRET,
        ETHOLYS_PLATFORM_ADMIN_EMAILS: LOGIN_EMAIL,
        NEXT_PUBLIC_APP_URL: PUBLIC_ORIGIN,
        ANVIL_PREVIEW: '1',
        PORT: String(APP_PORT),
        NODE_OPTIONS: `--max-old-space-size=${NODE_HEAP_MB}`,
      }),
    });
    state.child = child;
    child.stdout.on('data', (d) => log(String(d)));
    child.stderr.on('data', (d) => log(String(d)));
    child.on('exit', (code, sig) => {
      if (state.child === child) {
        state.child = null;
        state.phase = 'error';
        state.error = `next dev exited (code ${code ?? sig})`;
        log(state.error);
      }
    });
    const up = await waitForPort(APP_PORT, 240_000, gen);
    if (gen !== state.generation) return;
    if (!up) throw new Error('next dev did not open its port within 4 min');
    state.phase = 'running';
    state.readyAt = new Date().toISOString();
    state.lastActivityAt = Date.now();
    log('next dev listening — warming /login');
    const warm = await localFetch('/login', 240_000).catch((e) => ({ status: 0, error: String(e?.message || e) }));
    log(`warm-up /login → ${warm.status || warm.error}`);
  })().catch(async (e) => {
    if (gen !== state.generation) return;
    state.phase = 'error';
    state.error = String(e?.message || e).slice(0, 3000);
    log(state.error);
    await killChild();
  });

  return statusView();
}

function localFetch(p, timeoutMs = 120_000, cookie = '') {
  return new Promise((resolve, reject) => {
    const headers = { host: new URL(PUBLIC_ORIGIN).host, 'x-forwarded-proto': 'http' };
    if (cookie) headers.cookie = cookie;
    const req = http.request(
      { host: '127.0.0.1', port: APP_PORT, method: 'GET', path: p, headers },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size < 600_000) chunks.push(c);
        });
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), bytes: size }),
        );
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchTool(body) {
  if (state.phase !== 'running') throw Object.assign(new Error(`preview is not running (phase ${state.phase})`), { status: 409 });
  const p = safeNextPath(body.path || '/');
  state.lastActivityAt = Date.now();
  const before = state.log.length;
  const session = body.anonymous === true ? null : await mintPreviewSession();
  const r = await localFetch(p, Math.min(300_000, Number(body.timeoutMs) || 180_000), session ? `${SESSION_COOKIE}=${session}` : '');
  const ct = String(r.headers['content-type'] || '');
  const text = /html/.test(ct) ? htmlToText(r.body) : r.body;
  return {
    path: p,
    status: r.status,
    loggedIn: !!session,
    location: rewriteLocation(r.headers.location, PUBLIC_ORIGIN, APP_PORT) || null,
    contentType: ct,
    bytes: r.bytes,
    snippet: capOutput(text, 4000).text,
    newLogLines: state.log.slice(before).slice(-40).join('\n'),
  };
}

// Idle / memory watchdog — previews must never starve production (web, Postgres, CHORUS).
setInterval(() => {
  if (state.phase === 'idle' || state.phase === 'error') return;
  const avail = hostMemAvailableMb();
  if (avail !== null && avail < MIN_HOST_AVAIL_MB) {
    stopPreview(`low host memory (${avail} MB available)`).catch(() => {});
    return;
  }
  if (state.phase === 'running' && state.lastActivityAt && Date.now() - state.lastActivityAt > IDLE_MS) {
    stopPreview(`idle > ${Math.round(IDLE_MS / 60_000)} min`).catch(() => {});
  }
}, 15_000).unref();

// ---- control API (bearer) ----------------------------------------------------------------
function authOk(req) {
  const h = String(req.headers.authorization || '');
  const a = Buffer.from(h.startsWith('Bearer ') ? h.slice(7) : '');
  const b = Buffer.from(SECRET);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sendJson(res, status, body) {
  const s = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

const control = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://preview');
  try {
    if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { ok: true, version: VERSION, phase: state.phase });
    if (!authOk(req)) return sendJson(res, 401, { error: 'unauthorized' });
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
    const body = await readBody(req);
    switch (url.pathname) {
      case '/v1/preview/start':
        return sendJson(res, 200, await startPreview(String(body.workspaceId || ''), { resetDb: body.resetDb === true, restart: body.restart === true }));
      case '/v1/preview/stop':
        if (body.workspaceId && body.workspaceId !== state.workspaceId) return sendJson(res, 200, statusView());
        return sendJson(res, 200, await stopPreview(String(body.reason || 'stopped by user').slice(0, 200)));
      case '/v1/preview/status':
        return sendJson(res, 200, statusView());
      case '/v1/preview/fetch':
        if (body.workspaceId && body.workspaceId !== state.workspaceId) {
          return sendJson(res, 409, { error: 'preview is running another session' });
        }
        return sendJson(res, 200, await fetchTool(body));
      default:
        return sendJson(res, 404, { error: 'not found' });
    }
  } catch (e) {
    const status = Number(e?.status) || (e instanceof SyntaxError ? 400 : 500);
    if (status >= 500 && status !== 503) console.error('[anvil-preview]', url.pathname, e?.stack || e);
    return sendJson(res, status, { error: String(e?.message || e).slice(0, 2000) });
  }
});
control.requestTimeout = 0;
control.listen(CONTROL_PORT, '0.0.0.0', () => console.log(`[anvil-preview] v${VERSION} control :${CONTROL_PORT} proxy :${PROXY_PORT} origin ${PUBLIC_ORIGIN}`));

// ---- gated proxy (public via Caddy) --------------------------------------------------------
function page(res, status, title, text, refresh = false) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex">${
    refresh ? '<meta http-equiv="refresh" content="4">' : ''
  }<title>${title}</title><style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#cbd5e1;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}div{max-width:560px;padding:24px;text-align:center}h1{color:#fbbf24;font-size:18px}p{font-size:14px;line-height:1.5}</style></head><body><div><h1>ANVIL preview · ${title}</h1><p>${text}</p></div></body></html>`;
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  res.end(html);
}

function gateFromRequest(req) {
  const tok = parseCookies(req.headers.cookie)[COOKIE];
  return tok ? verifyGateToken(SECRET, tok, 'c') : null;
}

function isHttps(req) {
  return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function withPreviewHeaders(headers, https) {
  const h = { ...headers, 'x-robots-tag': 'noindex' };
  if (FRAME_ANCESTORS && !h['content-security-policy']) h['content-security-policy'] = `frame-ancestors 'self' ${FRAME_ANCESTORS}`;
  delete h['x-frame-options'];
  if (h.location) h.location = rewriteLocation(h.location, PUBLIC_ORIGIN, APP_PORT);
  if (h['set-cookie']) h['set-cookie'] = [].concat(h['set-cookie']).map((c) => rewriteSetCookie(c, https));
  return h;
}

const proxy = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://preview');
  if (url.pathname === '/__anvil_gate') {
    const p = verifyGateToken(SECRET, url.searchParams.get('t'), 'h');
    if (!p) return page(res, 401, 'link expired', 'Open the preview again from ANVIL (Lab → ANVIL → Preview).');
    const https = isHttps(req);
    const cookieTok = signGateToken(SECRET, { u: p.u, s: p.s, k: 'c', exp: Math.floor(Date.now() / 1000) + COOKIE_TTL_SEC });
    const attrs = https ? 'Secure; SameSite=None; Partitioned' : 'SameSite=Lax';
    const cookies = [`${COOKIE}=${cookieTok}; Path=/; HttpOnly; ${attrs}; Max-Age=${COOKIE_TTL_SEC}`];
    // Auto-login as the seeded demo user: no login form inside the (third-party) iframe.
    const session = p.s === state.workspaceId && state.phase === 'running' ? await mintPreviewSession() : null;
    if (session) cookies.push(`${SESSION_COOKIE}=${session}; Path=/; HttpOnly; ${attrs}; Max-Age=${COOKIE_TTL_SEC}`);
    res.writeHead(302, {
      'Set-Cookie': cookies,
      Location: safeNextPath(url.searchParams.get('next')),
      'Cache-Control': 'no-store',
    });
    return res.end();
  }
  const gate = gateFromRequest(req);
  if (!gate) return page(res, 401, 'restricted', 'This preview is only for ANVIL members. Open it from Lab → ANVIL → Preview.');
  if (gate.s !== state.workspaceId) {
    return page(res, 409, 'another session', 'The preview is now showing a different ANVIL session. Start the preview again from your session.');
  }
  if (state.phase !== 'running') {
    const msg =
      state.phase === 'error'
        ? `Preview failed: ${String(state.error || '').slice(0, 300).replace(/</g, '&lt;')}`
        : state.phase === 'idle'
          ? `Preview stopped${state.stopReason ? ` (${state.stopReason})` : ''}. Start it again from ANVIL.`
          : `Starting (${state.phase})… the first compile can take 1–3 minutes.`;
    return page(res, 503, state.phase, msg, state.phase === 'preparing' || state.phase === 'starting');
  }
  state.lastActivityAt = Date.now();
  // `next dev` keeps its own host (localhost:3101) in nextUrl.origin; with proto https the
  // middleware's self-fetches (/api/internal/*-scope) hit TLS on a plain-HTTP port.
  const headers = { ...req.headers, cookie: stripCookie(req.headers.cookie, COOKIE), 'x-forwarded-proto': 'http' };
  if (!headers.cookie) delete headers.cookie;
  const up = http.request({ host: '127.0.0.1', port: APP_PORT, method: req.method, path: req.url, headers }, (ur) => {
    res.writeHead(ur.statusCode || 502, withPreviewHeaders(ur.headers, isHttps(req)));
    ur.pipe(res);
  });
  up.on('error', () => {
    if (!res.headersSent) page(res, 502, 'unavailable', 'The preview server is restarting. Retry in a few seconds.', true);
    else res.destroy();
  });
  req.pipe(up);
});

proxy.on('upgrade', (req, socket, head) => {
  const gate = gateFromRequest(req);
  if (!gate || gate.s !== state.workspaceId || state.phase !== 'running') {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  const upstream = net.connect(APP_PORT, '127.0.0.1', () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      const v = k.toLowerCase() === 'cookie' ? stripCookie(req.rawHeaders[i + 1], COOKIE) : req.rawHeaders[i + 1];
      if (v) lines.push(`${k}: ${v}`);
    }
    upstream.write(lines.join('\r\n') + '\r\n\r\n');
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});
proxy.requestTimeout = 0;
proxy.listen(PROXY_PORT, '0.0.0.0');

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await killChild();
    process.exit(0);
  });
}
