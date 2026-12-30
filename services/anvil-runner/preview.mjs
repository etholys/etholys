// ANVIL live preview — runs ONE session workspace at a time against a disposable staging Postgres,
// behind a signed-cookie gate. Control API (bearer) on :8792, gated proxy on :3100.
// Modes: `build` (default) = `next build` in a stable dir (webpack cache reused across sessions) +
// `next start`; `dev` = `next dev` (fast for public pages, too heavy for /hub on this host).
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
import { acquireHeavy, heavyHolder, prodBuildActive } from './lib/heavy-lock.mjs';
import { BUILD_STEPS, buildProgress, isDocsOnlyChange, nextCacheDirName, parseBuildLine, rsyncChangedPaths, stripAnsi, tunedNextConfig, upstreamHostHeaders } from './lib/preview-build.mjs';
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

const VERSION = '1.2.1';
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
const BUILD_DIR = path.join(DATA, 'preview-build', 'web');
const BUILD_STATS = path.join(DATA, 'preview-build', 'stats.json');
const BUILD_STAMP = path.join(BUILD_DIR, '.anvil-build.json');
const BUILD_HEAP_MB = Number(process.env.ANVIL_PREVIEW_BUILD_HEAP_MB || 2048);
const RUN_HEAP_MB = Number(process.env.ANVIL_PREVIEW_RUN_HEAP_MB || 1024);
// Host must keep this much free while a preview builds; the build is refused / killed below it.
const BUILD_FLOOR_MB = Number(process.env.ANVIL_PREVIEW_BUILD_FLOOR_MB || 1500);
const BUILD_PEAK_MB = Number(process.env.ANVIL_PREVIEW_BUILD_PEAK_MB || 3000);
const BUILD_TIMEOUT_MS = 30 * 60_000;
const FONTS_MOCK = '/app/preview-fonts.cjs';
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
  phase: 'idle', // idle | preparing | waiting | building | starting | running | error
  mode: 'build', // build (next build + next start) | dev (next dev)
  build: null, // { step, label, pages, startedAt, expectedSec, warm, reused, waitReason }
  metrics: null, // last build: { buildSec, warm, peakMb, minHostAvailMb, runMb }
  abort: null, // AbortController of the current start (waiting for the heavy slot)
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
    const now = Date.now();
    // Same resolved scope claims the app's jwt callback gives a company admin: without them the
    // middleware's /api/internal/*-scope self-fetches recurse through the middleware itself.
    return await encode({
      secret: NEXTAUTH_SECRET,
      maxAge: COOKIE_TTL_SEC,
      token: {
        sub: state.loginUserId,
        id: state.loginUserId,
        email: LOGIN_EMAIL,
        name: 'ANVIL Preview',
        role: 'ADMIN',
        locale: 'pt',
        forgeAccessMode: 'organization',
        allowedCourseIds: [],
        forgeHomePath: '/hub',
        forgeScopeCheckedAt: now,
        workspaceAccessMode: 'full',
        allowedSystems: [],
        allowedTools: [],
        workspaceHomePath: '/hub',
        platformAdmin: false,
        workspaceScopeCheckedAt: now,
        studioAccessMode: 'member',
        studioTargets: [],
        studioHomePath: '/hub/studio',
        studioScopeCheckedAt: now,
        siepAccessMode: 'organization',
        allowedProjectIds: [],
        siepHomePath: '/hub',
        siepScopeCheckedAt: now,
        workAccessMode: 'member',
        workFolderIds: [],
        workHomePath: '/hub/work',
        workScopeCheckedAt: now,
      },
    });
  } catch (e) {
    log(`auto-login unavailable: ${e?.message || e}`);
    return null;
  }
}

function log(line) {
  const ts = new Date().toISOString().slice(11, 19);
  for (const l of stripAnsi(line).split('\n')) {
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

/** Container working set (usage minus reclaimable page cache), like `docker stats`. */
function containerMemMb() {
  for (const [cur, stat, key] of [
    ['/sys/fs/cgroup/memory.current', '/sys/fs/cgroup/memory.stat', 'inactive_file'],
    ['/sys/fs/cgroup/memory/memory.usage_in_bytes', '/sys/fs/cgroup/memory/memory.stat', 'total_inactive_file'],
  ]) {
    try {
      const used = Number(fs.readFileSync(cur, 'utf8').trim());
      const m = fs.readFileSync(stat, 'utf8').match(new RegExp(`^${key} (\\d+)`, 'm'));
      return Math.round((used - (m ? Number(m[1]) : 0)) / 1048576);
    } catch {
      /* next */
    }
  }
  return null;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function statusView() {
  const errors = state.log.filter((l) => /error|failed|⨯|unhandled|cannot find/i.test(l) && !isPreviewNoise(l)).slice(-25);
  const building = state.build && ['waiting', 'building', 'starting'].includes(state.phase);
  return {
    phase: state.phase,
    mode: state.mode,
    build: building ? { ...state.build, ...buildProgress(state.build) } : null,
    metrics: state.metrics,
    heavy: heavyHolder(DATA),
    workspaceId: state.workspaceId,
    startedAt: state.startedAt,
    readyAt: state.readyAt,
    lastActivityAt: state.lastActivityAt,
    idleTimeoutMin: Math.round(IDLE_MS / 60_000),
    stopReason: state.stopReason,
    error: state.error,
    publicOrigin: PUBLIC_ORIGIN,
    login: { email: LOGIN_EMAIL, password: LOGIN_PASSWORD },
    memory: {
      hostAvailableMb: hostMemAvailableMb(),
      containerMb: containerMemMb(),
      minHostAvailableMb: MIN_HOST_AVAIL_MB,
      buildFloorMb: BUILD_FLOOR_MB,
      buildNeedMb: BUILD_PEAK_MB + BUILD_FLOOR_MB,
    },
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
  state.abort?.abort();
  state.abort = null;
  state.build = null;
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
  const mode = opts.mode === 'dev' ? 'dev' : 'build';
  const active = ['preparing', 'waiting', 'building', 'starting', 'running'].includes(state.phase);
  if (state.workspaceId === id && active && state.mode === mode && !opts.restart) {
    return statusView();
  }
  const avail = hostMemAvailableMb();
  if (mode === 'dev' && avail !== null && avail < MIN_HOST_AVAIL_MB + 1200) {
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
  state.mode = mode;
  state.abort = new AbortController();
  const signal = state.abort.signal;
  log(`preview ${id} (${meta.branch}) — preparing (${mode === 'dev' ? 'next dev' : 'production build'})`);

  (async () => {
    await prepareDatabase(app, depsRoot, gen, opts);
    if (gen !== state.generation) return;
    if (mode === 'dev') await startDev(app, gen);
    else await buildAndStart({ app, key, depsRoot, gen, signal, rebuild: opts.rebuild === true, cacheKey: meta.repoKey || key });
  })().catch(async (e) => {
    if (gen !== state.generation) return;
    state.phase = 'error';
    state.error = String(e?.message || e).slice(0, 3000);
    log(state.error);
    await killChild();
  });

  return statusView();
}

/** Prisma client for the workspace schema, staging DB schema (db push) and the demo login seed. */
async function prepareDatabase(app, depsRoot, gen, opts) {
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
}

async function startDev(app, gen) {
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
}

// ---- production-build mode ------------------------------------------------------------
/**
 * Mirror the workspace app into the stable build dir (same absolute path for every session, so
 * the webpack cache in .next/cache stays valid). Returns the number of files that changed.
 */
function cacheHasWebpack(dir) {
  return fs.existsSync(path.join(dir, 'webpack')) || fs.existsSync(path.join(dir, 'cache', 'webpack'));
}

async function copyCacheTree(src, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const r = await run('rsync', ['-a', '--delete', `${src}/`, `${dest}/`], { timeoutMs: 300_000 });
  if (r.code !== 0) throw new Error(`cache copy failed\n${r.out.slice(-800)}`);
}

/** Restore webpack cache from the per-project copy, then from production main. */
async function seedNextCache(cacheKey) {
  const dest = path.join(BUILD_DIR, '.next', 'cache');
  if (cacheHasWebpack(dest)) return false;
  const candidates = [
    path.join(CACHE, 'next', nextCacheDirName(cacheKey)),
    path.join(CACHE, 'next', 'main'),
  ];
  for (const src of candidates) {
    if (!cacheHasWebpack(src) && !fs.existsSync(src)) continue;
    if (!fs.existsSync(src)) continue;
    try {
      await copyCacheTree(src, dest);
      log(`seeded webpack cache from ${path.basename(path.dirname(src))}/${path.basename(src)}`);
      return true;
    } catch (e) {
      log(`cache seed skipped: ${e?.message || e}`);
    }
  }
  return false;
}

async function persistNextCache(cacheKey) {
  const src = path.join(BUILD_DIR, '.next', 'cache');
  if (!fs.existsSync(src)) return;
  const dest = path.join(CACHE, 'next', nextCacheDirName(cacheKey));
  try {
    await copyCacheTree(src, dest);
  } catch (e) {
    log(`cache persist skipped: ${e?.message || e}`);
  }
}

async function syncBuildDir(app, depsRoot) {
  await fsp.mkdir(BUILD_DIR, { recursive: true });
  const r = await run(
    'rsync',
    [
      '-rlc', '--delete', '--itemize-changes',
      '--exclude=/node_modules', '--exclude=/.next', '--exclude=/next.config.js', '--exclude=/next.config.anvil-base.js',
      '--exclude=/.anvil-build.json', '--exclude=*.tsbuildinfo', '--exclude=*.tsbuildinfo.anvil', '--exclude=.env*',
      `${app}/`, `${BUILD_DIR}/`,
    ],
    { timeoutMs: 300_000 },
  );
  if (r.code !== 0) throw new Error(`rsync to build dir failed\n${r.out.slice(-1500)}`);
  const rsyncPaths = rsyncChangedPaths(r.out);
  let changes = rsyncPaths.length;
  let configChanged = false;
  const writeIfChanged = async (file, content) => {
    const cur = await fsp.readFile(file, 'utf8').catch(() => null);
    if (cur === content) return;
    await fsp.writeFile(file, content);
    changes += 1;
    configChanged = true;
  };
  const baseCfg = await fsp.readFile(path.join(app, 'next.config.js'), 'utf8').catch(() => 'module.exports = {};\n');
  await writeIfChanged(path.join(BUILD_DIR, 'next.config.anvil-base.js'), baseCfg);
  await writeIfChanged(path.join(BUILD_DIR, 'next.config.js'), tunedNextConfig());
  await ensureNodeModules(BUILD_DIR, depsRoot);
  return { changes, rsyncPaths, configChanged, docsOnly: !configChanged && isDocsOnlyChange(rsyncPaths) };
}

function buildEnv(extra = {}) {
  return previewEnv({
    DATABASE_URL,
    NEXTAUTH_URL: PUBLIC_ORIGIN,
    NEXTAUTH_SECRET,
    ETHOLYS_PLATFORM_ADMIN_EMAILS: LOGIN_EMAIL,
    NEXT_PUBLIC_APP_URL: PUBLIC_ORIGIN,
    ANVIL_PREVIEW: '1',
    ...extra,
  });
}

async function buildAndStart({ app, key, depsRoot, gen, signal, rebuild, cacheKey }) {
  state.phase = 'building';
  state.build = { step: 'sync', label: BUILD_STEPS.sync, pages: null, startedAt: null, expectedSec: null, warm: false, reused: false, waitReason: null };
  await seedNextCache(cacheKey || key);
  const sync = await syncBuildDir(app, depsRoot);
  if (gen !== state.generation) return;
  const schema = schemaSha(path.join(app, 'prisma', 'schema.prisma'));
  const stamp = readJson(BUILD_STAMP, null);
  const hasBuild = stamp?.ok && stamp.lockKey === key && stamp.schemaSha === schema && fs.existsSync(path.join(BUILD_DIR, '.next', 'BUILD_ID'));
  const reusable = !rebuild && hasBuild && (sync.changes === 0 || sync.docsOnly);
  if (reusable) {
    state.build.reused = true;
    const last = (readJson(BUILD_STATS, { runs: [] }).runs || []).slice(-1)[0];
    state.metrics = last ? { ...last, reused: true } : null;
    log(sync.docsOnly ? 'only documentation changed — reusing the last production build' : 'build dir unchanged since the last successful build — reusing it');
  } else {
    log(`${sync.changes} file(s) changed since the last build`);
    for (let attempt = 1; ; attempt++) {
      const outcome = await buildOnce({ key, schema, gen, signal });
      if (outcome === 'done' || gen !== state.generation) break;
      if (outcome !== 'prod-deploy' || attempt >= 4) throw new Error('next build interrupted');
      log('production deploy started — build stopped, will resume when it finishes');
    }
    if (gen === state.generation) await persistNextCache(cacheKey || key);
  }
  if (gen !== state.generation) return;
  await startServer(gen);
}

/** Wait for the heavy slot + free memory, then run `next build` under the memory floor. */
async function buildOnce({ key, schema, gen, signal }) {
  state.phase = 'waiting';
  state.build.step = 'waiting';
  state.build.label = BUILD_STEPS.waiting;
  const release = await acquireHeavy(DATA, { kind: 'preview-build', owner: 'anvil-preview', label: state.workspaceId }, {
    signal,
    onWait: (why) => (state.build.waitReason = why),
  });
  try {
    const need = BUILD_PEAK_MB + BUILD_FLOOR_MB;
    for (let waited = 0; ; waited += 5) {
      if (gen !== state.generation) return 'cancelled';
      const avail = hostMemAvailableMb();
      if (avail === null || avail >= need) break;
      if (waited >= 600) {
        throw Object.assign(
          new Error(
            `not enough free memory for a production build: ${avail} MB available on the host, needs ${need} MB (build peak ~${BUILD_PEAK_MB} MB + ${BUILD_FLOOR_MB} MB kept free for production). Stop other heavy work or use fast mode (next dev) for public pages.`,
          ),
          { status: 503 },
        );
      }
      state.build.waitReason = `waiting for free memory (${avail} MB available, need ${need} MB)`;
      await new Promise((r) => setTimeout(r, 5000));
    }
    if (gen !== state.generation) return 'cancelled';
    return await runNextBuild({ key, schema, gen });
  } finally {
    release();
  }
}

function runNextBuild({ key, schema, gen }) {
  const stats = readJson(BUILD_STATS, { cold: null, warm: null, runs: [] });
  const warm = fs.existsSync(path.join(BUILD_DIR, '.next', 'cache', 'webpack'));
  Object.assign(state.build, {
    step: 'compile',
    label: BUILD_STEPS.compile,
    pages: null,
    waitReason: null,
    startedAt: Date.now(),
    warm,
    expectedSec: (warm ? stats.warm : stats.cold) || (warm ? 240 : 540),
  });
  state.phase = 'building';
  fs.writeFileSync(BUILD_STAMP, JSON.stringify({ ok: false, startedAt: new Date().toISOString() }));
  log(`next build (${warm ? 'incremental — webpack cache' : 'cold'}; heap ${BUILD_HEAP_MB} MB, nice 15)`);
  const nextBin = path.join(BUILD_DIR, 'node_modules', 'next', 'dist', 'bin', 'next');
  const child = spawn('nice', ['-n', '15', 'node', nextBin, 'build', '--no-lint'], {
    cwd: BUILD_DIR,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: buildEnv({
      SKIP_TYPECHECK: '1',
      NEXT_FONT_GOOGLE_MOCKED_RESPONSES: FONTS_MOCK,
      NODE_OPTIONS: `--max-old-space-size=${BUILD_HEAP_MB}`,
    }),
  });
  state.child = child;
  const onData = (d) => {
    for (const line of stripAnsi(d).split(/[\r\n]+/)) parseBuildLine(line, state.build);
    log(String(d));
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  let peakMb = 0;
  let minAvail = Infinity;
  let lowSamples = 0;
  let killedFor = null;
  const kill = (why) => {
    killedFor = why;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  };
  const sampler = setInterval(() => {
    const c = containerMemMb();
    const a = hostMemAvailableMb();
    if (c !== null) peakMb = Math.max(peakMb, c);
    if (a !== null) minAvail = Math.min(minAvail, a);
    lowSamples = a !== null && a < BUILD_FLOOR_MB ? lowSamples + 1 : 0;
    if (lowSamples >= 2 && !killedFor) kill('memory');
    else if (prodBuildActive(DATA) && !killedFor) kill('prod-deploy');
    else if (Date.now() - state.build.startedAt > BUILD_TIMEOUT_MS && !killedFor) kill('timeout');
  }, 2000);
  return new Promise((resolve, reject) => {
    child.on('exit', (code, sig) => {
      clearInterval(sampler);
      if (state.child === child) state.child = null;
      if (gen !== state.generation) return resolve('cancelled');
      const buildSec = Math.round((Date.now() - state.build.startedAt) / 1000);
      const minHostAvailMb = Number.isFinite(minAvail) ? minAvail : null;
      if (killedFor === 'prod-deploy') return resolve('prod-deploy');
      if (killedFor === 'memory') {
        return reject(
          new Error(`build stopped to protect production: host free memory fell below ${BUILD_FLOOR_MB} MB (min ${minHostAvailMb} MB). Peak preview memory ${peakMb} MB.`),
        );
      }
      if (killedFor === 'timeout') return reject(new Error(`next build took longer than ${BUILD_TIMEOUT_MS / 60_000} min — stopped`));
      if (code !== 0) {
        const tail = state.log.filter((l) => !/^\d\d:\d\d:\d\d\s+at /.test(l)).slice(-30).join('\n');
        return reject(new Error(`next build failed (exit ${code ?? sig}) after ${buildSec}s\n${tail}`));
      }
      state.metrics = { buildSec, warm, peakMb, minHostAvailMb, runMb: null, at: new Date().toISOString() };
      const runs = [...(stats.runs || []), { ...state.metrics, workspaceId: state.workspaceId }].slice(-20);
      const next = { ...stats, [warm ? 'warm' : 'cold']: buildSec, runs };
      fs.writeFileSync(BUILD_STATS, JSON.stringify(next, null, 2));
      fs.writeFileSync(BUILD_STAMP, JSON.stringify({ ok: true, lockKey: key, schemaSha: schema, builtAt: new Date().toISOString(), buildSec }));
      log(`build OK in ${buildSec}s · peak preview memory ${peakMb} MB · min host free ${minHostAvailMb} MB`);
      resolve('done');
    });
  });
}

async function startServer(gen) {
  state.phase = 'starting';
  state.build.step = 'start';
  state.build.label = BUILD_STEPS.start;
  log('starting next start');
  const nextBin = path.join(BUILD_DIR, 'node_modules', 'next', 'dist', 'bin', 'next');
  const child = spawn('node', [nextBin, 'start', '-p', String(APP_PORT), '-H', '127.0.0.1'], {
    cwd: BUILD_DIR,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: buildEnv({ PORT: String(APP_PORT), NODE_OPTIONS: `--max-old-space-size=${RUN_HEAP_MB}` }),
  });
  state.child = child;
  child.stdout.on('data', (d) => log(String(d)));
  child.stderr.on('data', (d) => log(String(d)));
  child.on('exit', (code, sig) => {
    if (state.child === child) {
      state.child = null;
      state.phase = 'error';
      state.error = `next start exited (code ${code ?? sig})`;
      log(state.error);
    }
  });
  const up = await waitForPort(APP_PORT, 120_000, gen);
  if (gen !== state.generation) return;
  if (!up) throw new Error('next start did not open its port within 2 min');
  state.phase = 'running';
  state.readyAt = new Date().toISOString();
  state.lastActivityAt = Date.now();
  const session = await mintPreviewSession();
  for (const p of ['/login', '/hub']) {
    const w = await localFetch(p, 120_000, p === '/hub' && session ? `${SESSION_COOKIE}=${session}` : '').catch((e) => ({ status: 0, error: String(e?.message || e) }));
    log(`warm-up ${p} → ${w.status || w.error}`);
  }
  if (state.metrics && gen === state.generation) state.metrics.runMb = containerMemMb();
  log(`next start ready · preview memory ${containerMemMb()} MB`);
}

function localFetch(p, timeoutMs = 120_000, cookie = '') {
  return new Promise((resolve, reject) => {
    const headers = { ...upstreamHostHeaders(state.mode, new URL(PUBLIC_ORIGIN).host, APP_PORT), 'x-forwarded-proto': 'http' };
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
        return sendJson(
          res,
          200,
          await startPreview(String(body.workspaceId || ''), {
            resetDb: body.resetDb === true,
            restart: body.restart === true,
            rebuild: body.rebuild === true,
            mode: body.mode === 'dev' ? 'dev' : 'build',
          }),
        );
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
    const b = state.build ? { ...state.build, ...buildProgress(state.build) } : null;
    const msg =
      state.phase === 'error'
        ? `Preview failed: ${String(state.error || '').slice(0, 300).replace(/</g, '&lt;')}`
        : state.phase === 'idle'
          ? `Preview stopped${state.stopReason ? ` (${state.stopReason})` : ''}. Start it again from ANVIL.`
          : b && state.mode === 'build'
            ? `${b.label}${b.waitReason && state.phase === 'waiting' ? ` — ${b.waitReason}` : ''}${
                b.startedAt ? ` · ${Math.round(b.progress * 100)}% · ~${Math.ceil(b.etaSec / 60)} min left` : ''
              }`
            : `Starting (${state.phase})… the first compile can take 1–3 minutes.`;
    return page(res, 503, state.phase, msg, ['preparing', 'waiting', 'building', 'starting'].includes(state.phase));
  }
  state.lastActivityAt = Date.now();
  // `next dev` keeps its own host (localhost:3101) in nextUrl.origin; with proto https the
  // middleware's self-fetches (/api/internal/*-scope) hit TLS on a plain-HTTP port.
  const headers = {
    ...req.headers,
    ...upstreamHostHeaders(state.mode, req.headers.host || new URL(PUBLIC_ORIGIN).host, APP_PORT),
    cookie: stripCookie(req.headers.cookie, COOKIE),
    'x-forwarded-proto': 'http',
  };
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
    const hostHeaders = upstreamHostHeaders(state.mode, req.headers.host || new URL(PUBLIC_ORIGIN).host, APP_PORT);
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      const lk = k.toLowerCase();
      if (lk === 'x-forwarded-host') continue;
      const v = lk === 'cookie' ? stripCookie(req.rawHeaders[i + 1], COOKIE) : lk === 'host' ? hostHeaders.host : req.rawHeaders[i + 1];
      if (v) lines.push(`${k}: ${v}`);
    }
    if (hostHeaders['x-forwarded-host']) lines.push(`X-Forwarded-Host: ${hostHeaders['x-forwarded-host']}`);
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
