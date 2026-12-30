// ANVIL runner — isolated cloud workspaces (git clone per session) for the Lab coding agent.
// Internal-only HTTP API (bearer secret). Never publish this port to the internet.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  applyStrReplace,
  capOutput,
  isDeniedPath,
  isValidBranchName,
  isValidWorkspaceId,
  parseGithubUrl,
  resolveInside,
} from './lib/paths.mjs';
import { lockKey, schemaSha } from './lib/deps.mjs';
import { acquireHeavy } from './lib/heavy-lock.mjs';
import { selectRelevantTests } from './lib/tests-select.mjs';
import {
  closeTerminal,
  openTerminal,
  reapTerminals,
  resizeTerminal,
  subscribeTerminal,
  terminalInfo,
  writeTerminal,
} from './lib/terminal.mjs';

const VERSION = '1.3.1';
const PORT = Number(process.env.PORT || 8790);
const DATA = process.env.ANVIL_RUNNER_DATA || '/data';
const REPOS = path.join(DATA, 'repos');
const WS = path.join(DATA, 'ws');
const CACHE = path.join(DATA, 'cache');
const HOME_DIR = path.join(DATA, 'home');
const ASKPASS = process.env.ANVIL_RUNNER_ASKPASS || path.join(path.dirname(new URL(import.meta.url).pathname), 'askpass.sh');
const MAX_BODY = 6 * 1024 * 1024;
const MAX_READ_BYTES = 2 * 1024 * 1024;
const EXEC_DEFAULT_MS = 120_000;
const EXEC_MAX_MS = 900_000;
const WS_IDLE_DAYS = Math.max(1, Number(process.env.ANVIL_WS_IDLE_DAYS || 7));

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
    /* no file — dev mode */
  }
  if (!v) v = (process.env[envName] || '').trim();
  delete process.env[envName];
  return v;
}

const RUNNER_SECRET = loadSecret('runner_secret', 'ANVIL_RUNNER_SECRET');
const GITHUB_TOKEN = loadSecret('github_token', 'ANVIL_GITHUB_TOKEN');

if (!RUNNER_SECRET || RUNNER_SECRET.length < 24) {
  console.error('[anvil-runner] ANVIL_RUNNER_SECRET missing or too short (min 24 chars)');
  process.exit(1);
}

for (const d of [REPOS, WS, CACHE, HOME_DIR, path.join(CACHE, 'deps'), path.join(CACHE, 'npm'), path.join(CACHE, 'tsbuild'), path.join(DATA, 'locks')]) {
  fs.mkdirSync(d, { recursive: true });
}
// Pre-1.3 per-workspace buildinfo (absolute layout, not reusable) — superseded by the in-workspace one.
for (const f of fs.readdirSync(path.join(CACHE, 'tsbuild'))) {
  if (!f.startsWith('warm-')) fs.rmSync(path.join(CACHE, 'tsbuild', f), { force: true });
}

/** Env for agent-driven commands: no secrets, confined HOME. */
function sandboxEnv(extra = {}) {
  return {
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: HOME_DIR,
    LANG: 'C.UTF-8',
    TERM: 'dumb',
    CI: '1',
    FORCE_COLOR: '0',
    NEXT_TELEMETRY_DISABLED: '1',
    npm_config_cache: path.join(CACHE, 'npm'),
    npm_config_update_notifier: 'false',
    NODE_OPTIONS: '--max-old-space-size=1536',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    ...extra,
  };
}

const GIT_SAFE_ARGS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'safe.directory=*'];

// ---- cancellable commands (Stop in the ANVIL UI) ----------------------------------
const runningByWorkspace = new Map(); // workspaceId -> Set<kill()>

function trackKill(workspaceId, kill) {
  if (!workspaceId) return () => {};
  let set = runningByWorkspace.get(workspaceId);
  if (!set) runningByWorkspace.set(workspaceId, (set = new Set()));
  set.add(kill);
  return () => {
    set.delete(kill);
    if (!set.size) runningByWorkspace.delete(workspaceId);
  };
}

function cancelWorkspaceCommands(workspaceId) {
  const set = runningByWorkspace.get(workspaceId);
  const n = set ? set.size : 0;
  for (const kill of set ? [...set] : []) kill('cancelled');
  return { cancelled: n };
}

/**
 * opts.workspaceId registers the process for `cancel`; opts.signal (request aborted) kills it too.
 * Resolves with cancelled=true when killed that way.
 */
function run(cmd, args, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const maxOut = opts.maxOut ?? 400_000;
  return new Promise((resolve) => {
    const started = Date.now();
    let out = '';
    let err = '';
    let timedOut = false;
    let cancelled = false;
    let child;
    if (opts.signal?.aborted) {
      resolve({ code: -1, stdout: '', stderr: 'cancelled', timedOut: false, cancelled: true, durationMs: 0 });
      return;
    }
    try {
      child = spawn(cmd, args, {
        cwd: opts.cwd,
        env: opts.env || sandboxEnv(),
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e?.message || e), timedOut: false, durationMs: 0 });
      return;
    }
    const kill = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          /* gone */
        }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const cancel = () => {
      cancelled = true;
      kill();
    };
    const untrack = trackKill(opts.workspaceId, cancel);
    opts.signal?.addEventListener('abort', cancel, { once: true });
    child.stdout.on('data', (d) => {
      out += d;
      if (out.length > maxOut * 2) out = out.slice(-maxOut);
    });
    child.stderr.on('data', (d) => {
      err += d;
      if (err.length > maxOut * 2) err = err.slice(-maxOut);
    });
    child.on('error', (e) => {
      err += String(e?.message || e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      untrack();
      opts.signal?.removeEventListener('abort', cancel);
      if (cancelled) err += `${err ? '\n' : ''}[cancelled by user]`;
      resolve({ code: code ?? -1, stdout: out, stderr: err, timedOut, cancelled, durationMs: Date.now() - started });
    });
  });
}

function git(cwd, args, opts = {}) {
  return run('git', [...GIT_SAFE_ARGS, ...args], { cwd, env: sandboxEnv(opts.env), timeoutMs: opts.timeoutMs ?? 120_000 });
}

/** Network git (fetch/push/clone): token only via askpass env of this one subprocess. */
function gitNet(cwd, args, timeoutMs = 300_000) {
  return run('git', [...GIT_SAFE_ARGS, '-c', 'credential.helper=', ...args], {
    cwd,
    timeoutMs,
    env: sandboxEnv({ GIT_ASKPASS: ASKPASS, ANVIL_GIT_TOKEN: GITHUB_TOKEN }),
  });
}

async function gitOk(cwd, args, opts) {
  const r = await git(cwd, args, opts);
  if (r.code !== 0) {
    throw Object.assign(new Error(`git ${args[0]} failed: ${(r.stderr || r.stdout).slice(-1500)}`), { status: 500 });
  }
  return r.stdout;
}

const DANGEROUS_GIT_CONFIG =
  /^(url\..*|credential\..*|http\..*|include\..*|includeif\..*|core\.(askpass|fsmonitor|sshcommand|gitproxy|hookspath)|.*\.(uploadpack|receivepack|proxy|pushurl))$/i;

async function assertSafeGitConfig(cwd) {
  const r = await git(cwd, ['config', '--local', '--list', '--name-only']);
  const bad = r.stdout
    .split('\n')
    .map((s) => s.trim())
    .filter((k) => k && DANGEROUS_GIT_CONFIG.test(k));
  if (bad.length) {
    throw Object.assign(new Error(`refusing network git: unsafe local git config (${bad.join(', ')})`), { status: 409 });
  }
}

// ---- locks ------------------------------------------------------------------
const locks = new Map();
async function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  let release;
  const next = new Promise((r) => (release = r));
  locks.set(key, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === next) locks.delete(key);
  }
}

let execSlots = 2;
const execQueue = [];
async function withExecSlot(fn) {
  if (execSlots <= 0) await new Promise((r) => execQueue.push(r));
  execSlots -= 1;
  try {
    return await fn();
  } finally {
    execSlots += 1;
    const n = execQueue.shift();
    if (n) n();
  }
}

// ---- workspace metadata -------------------------------------------------------
function metaPath(id) {
  return path.join(WS, `${id}.json`);
}
function wsDir(id) {
  return path.join(WS, id);
}

async function loadMeta(id) {
  if (!isValidWorkspaceId(id)) throw Object.assign(new Error('invalid workspace id'), { status: 400 });
  try {
    const meta = JSON.parse(await fsp.readFile(metaPath(id), 'utf8'));
    if (!fs.existsSync(path.join(wsDir(id), '.git'))) throw new Error('missing');
    // meta mtime = last activity (idle cleanup).
    const now = new Date();
    await fsp.utimes(metaPath(id), now, now).catch(() => {});
    return meta;
  } catch {
    throw Object.assign(new Error('workspace not found — call ensure first'), { status: 404 });
  }
}

async function ensureBaseRepo(repo) {
  const dir = path.join(REPOS, repo.key);
  if (fs.existsSync(path.join(dir, '.git'))) return dir;
  if (!GITHUB_TOKEN) throw Object.assign(new Error('runner has no ANVIL_GITHUB_TOKEN'), { status: 500 });
  const tmp = `${dir}.tmp-${Date.now()}`;
  const r = await gitNet(REPOS, ['clone', '--no-tags', repo.url, tmp], 600_000);
  if (r.code !== 0) {
    await fsp.rm(tmp, { recursive: true, force: true });
    throw Object.assign(new Error(`clone failed: ${r.stderr.slice(-800)}`), { status: 502 });
  }
  await fsp.rename(tmp, dir);
  // Symlinked node_modules are not matched by `node_modules/` in .gitignore.
  await ensureExcludes(dir);
  return dir;
}

async function ensureExcludes(baseDir) {
  const f = path.join(baseDir, '.git', 'info', 'exclude');
  const cur = await fsp.readFile(f, 'utf8').catch(() => '');
  const missing = ['node_modules', '*.tsbuildinfo.anvil'].filter((p) => !cur.split('\n').includes(p));
  if (missing.length) await fsp.appendFile(f, `\n${missing.join('\n')}\n`);
}

async function fetchBase(baseDir, repo, branch) {
  await assertSafeGitConfig(baseDir);
  const r = await gitNet(baseDir, ['fetch', '--no-tags', repo.url, `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  if (r.code !== 0) throw Object.assign(new Error(`fetch failed: ${r.stderr.slice(-800)}`), { status: 502 });
}

async function ensureWorkspace(body) {
  const id = String(body.workspaceId || '');
  if (!isValidWorkspaceId(id)) throw Object.assign(new Error('invalid workspaceId'), { status: 400 });
  const repo = parseGithubUrl(body.repoUrl);
  const baseBranch = String(body.baseBranch || 'main');
  const branch = String(body.branch || `anvil/${id}`);
  if (!isValidBranchName(baseBranch) || !isValidBranchName(branch) || !branch.startsWith('anvil/')) {
    throw Object.assign(new Error('invalid branch (must be anvil/*)'), { status: 400 });
  }
  return withLock(`repo:${repo.key}`, async () => {
    const dir = wsDir(id);
    let created = false;
    if (!fs.existsSync(path.join(dir, '.git'))) {
      const baseDir = await ensureBaseRepo(repo);
      await ensureExcludes(baseDir);
      await fetchBase(baseDir, repo, baseBranch);
      await git(baseDir, ['worktree', 'prune']);
      const hasLocal = (await git(baseDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0;
      if (!hasLocal) {
        // Session branch may exist remotely (workspace volume lost) — recover it.
        const rf = await gitNet(baseDir, ['fetch', '--no-tags', repo.url, `+refs/heads/${branch}:refs/heads/${branch}`]);
        if (rf.code !== 0) {
          await gitOk(baseDir, ['branch', branch, `refs/remotes/origin/${baseBranch}`]);
        }
      }
      await gitOk(baseDir, ['worktree', 'add', dir, branch], { timeoutMs: 300_000 });
      created = true;
    }
    const meta = {
      workspaceId: id,
      repoUrl: repo.url,
      repoKey: repo.key,
      baseBranch,
      branch,
      depsDir: String(body.depsDir || (fs.existsSync(path.join(dir, 'apps/web/package-lock.json')) ? 'apps/web' : '.')),
      createdAt: new Date().toISOString(),
    };
    if (!created && fs.existsSync(metaPath(id))) {
      Object.assign(meta, JSON.parse(await fsp.readFile(metaPath(id), 'utf8')));
    }
    await fsp.writeFile(metaPath(id), JSON.stringify(meta, null, 2));
    const linked = await linkDeps(meta).catch(() => false);
    if (body.prepareDeps !== false) startDepsInstall(meta).catch(() => {});
    // New workspace: warm its tsc buildinfo in the background so the first verify is incremental.
    if (created && linked && body.prewarm !== false) {
      verifyTool(meta, { tests: false, prewarm: true }).catch((e) => console.error('[anvil-runner] prewarm', id, e?.message || e));
    }
    // status stages the index: same lock as every other git write on this worktree.
    return { created, ...(await withLock(`ws:${id}`, () => workspaceStatus(meta))) };
  });
}

// ---- dependencies cache (shared node_modules keyed by lockfile) ---------------
const depsJobs = new Map();

function depsKeyFor(meta) {
  return lockKey(path.join(wsDir(meta.workspaceId), meta.depsDir, 'package-lock.json'));
}

function depsState(meta) {
  const key = depsKeyFor(meta);
  if (!key) return { state: 'none' };
  const dir = path.join(CACHE, 'deps', key);
  if (fs.existsSync(path.join(dir, '.ready'))) return { state: 'ready', key };
  const job = depsJobs.get(key);
  if (job) return { state: job.state, key, log: job.log?.slice(-2000) };
  return { state: 'missing', key };
}

async function linkDeps(meta) {
  const st = depsState(meta);
  if (st.state !== 'ready') return false;
  const link = path.join(wsDir(meta.workspaceId), meta.depsDir, 'node_modules');
  const target = path.join(CACHE, 'deps', st.key, 'node_modules');
  try {
    const cur = await fsp.readlink(link);
    if (cur === target) return true;
    await fsp.unlink(link);
  } catch {
    if (fs.existsSync(link)) return false; // real dir created by the agent; leave it
  }
  await fsp.symlink(target, link);
  return true;
}

function readyDeps() {
  const root = path.join(CACHE, 'deps');
  return fs
    .readdirSync(root)
    .map((k) => {
      try {
        return { key: k, dir: path.join(root, k), at: fs.statSync(path.join(root, k, '.ready')).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.at - a.at);
}

function newestReadyDeps(exceptKey) {
  return readyDeps().find((d) => d.key !== exceptKey)?.dir || null;
}

/** Keep the 3 newest installs plus any still used by a workspace (~1.7 GB each). */
async function pruneDeps() {
  const used = new Set();
  for (const f of await fsp.readdir(WS).catch(() => [])) {
    if (!f.endsWith('.json')) continue;
    try {
      const meta = JSON.parse(await fsp.readFile(path.join(WS, f), 'utf8'));
      const k = depsKeyFor(meta);
      if (k) used.add(k);
    } catch {
      /* skip */
    }
  }
  for (const d of readyDeps().slice(3)) {
    if (used.has(d.key) || depsJobs.get(d.key)?.state === 'installing') continue;
    await fsp.rm(d.dir, { recursive: true, force: true });
    console.log(`[anvil-runner] pruned deps cache ${d.key}`);
  }
}

async function startDepsInstall(meta) {
  const st = depsState(meta);
  if (st.state === 'ready' || st.state === 'installing' || st.state === 'none') return st;
  const key = st.key;
  const job = { state: 'installing', log: '' };
  depsJobs.set(key, job);
  (async () => {
    const src = path.join(wsDir(meta.workspaceId), meta.depsDir);
    const dir = path.join(CACHE, 'deps', key);
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.mkdir(dir, { recursive: true });
    for (const f of ['package.json', 'package-lock.json']) await fsp.copyFile(path.join(src, f), path.join(dir, f));
    if (fs.existsSync(path.join(src, 'prisma'))) await fsp.cp(path.join(src, 'prisma'), path.join(dir, 'prisma'), { recursive: true });
    const env = sandboxEnv({ NODE_OPTIONS: '--max-old-space-size=1024' });
    // Lockfile changed: start from a full copy of the newest ready install and let npm reconcile
    // only the packages that differ (minutes faster than a cold npm ci). Real copy, not hardlinks:
    // npm/prisma rewrite files in place and must not touch the other cache.
    const prev = newestReadyDeps(key);
    let r = null;
    if (prev) {
      job.log += `seeding from deps ${path.basename(prev)}\n`;
      const cp = await run('cp', ['-a', path.join(prev, 'node_modules'), path.join(dir, 'node_modules')], { env, timeoutMs: 900_000 });
      if (cp.code === 0) {
        r = await withExecSlot(() =>
          run('npm', ['install', '--prefer-offline', '--legacy-peer-deps', '--no-audit', '--no-fund'], { cwd: dir, env, timeoutMs: 1_500_000 }),
        );
        job.log += r.stdout.slice(-3000) + r.stderr.slice(-3000);
      }
      if (!r || r.code !== 0) {
        job.log += 'seeded install failed — falling back to npm ci\n';
        await fsp.rm(path.join(dir, 'node_modules'), { recursive: true, force: true });
        r = null;
      }
    }
    if (!r) {
      r = await withExecSlot(() =>
        run('npm', ['ci', '--legacy-peer-deps', '--no-audit', '--no-fund'], { cwd: dir, env, timeoutMs: 1_500_000 }),
      );
      job.log += r.stdout.slice(-4000) + r.stderr.slice(-4000);
    }
    if (r.code !== 0) {
      job.state = 'error';
      return;
    }
    if (fs.existsSync(path.join(dir, 'prisma', 'schema.prisma'))) {
      const g = await run('npx', ['--no-install', 'prisma', 'generate', '--schema', 'prisma/schema.prisma'], { cwd: dir, env, timeoutMs: 300_000 });
      job.log += g.stdout.slice(-2000) + g.stderr.slice(-2000);
      if (g.code === 0) await fsp.writeFile(path.join(dir, '.prisma-schema-sha'), schemaSha(path.join(dir, 'prisma', 'schema.prisma')));
    }
    await fsp.writeFile(path.join(dir, '.ready'), new Date().toISOString());
    job.state = 'ready';
    await pruneDeps().catch(() => {});
  })().catch((e) => {
    job.state = 'error';
    job.log += String(e?.stack || e);
  });
  return { state: 'installing', key };
}

// ---- git status / diff ----------------------------------------------------------
async function mergeBase(meta) {
  const dir = wsDir(meta.workspaceId);
  const r = await git(dir, ['merge-base', 'HEAD', `refs/remotes/origin/${meta.baseBranch}`]);
  return r.code === 0 ? r.stdout.trim() : '';
}

/** Stage everything so untracked files show up in diffs and tree hashes. */
async function stageAll(dir) {
  await gitOk(dir, ['add', '-A']);
}

async function changedFiles(meta) {
  const dir = wsDir(meta.workspaceId);
  await stageAll(dir);
  const mb = await mergeBase(meta);
  const out = await gitOk(dir, ['diff', '--cached', '--name-status', '--no-renames', mb || 'HEAD']);
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [status, ...rest] = l.split('\t');
      return { status, path: rest.join('\t') };
    });
}

async function workspaceStatus(meta) {
  const dir = wsDir(meta.workspaceId);
  const head = (await gitOk(dir, ['rev-parse', 'HEAD'])).trim();
  const porcelain = await gitOk(dir, ['status', '--porcelain']);
  const uncommitted = porcelain.split('\n').filter(Boolean).length;
  const files = await changedFiles(meta);
  const tree = (await gitOk(dir, ['write-tree'])).trim();
  const mb = await mergeBase(meta);
  let behind = null;
  let ahead = null;
  const lr = await git(dir, ['rev-list', '--left-right', '--count', `refs/remotes/origin/${meta.baseBranch}...HEAD`]);
  if (lr.code === 0) {
    const [b, a] = lr.stdout.trim().split(/\s+/).map(Number);
    behind = b;
    ahead = a;
  }
  return {
    workspaceId: meta.workspaceId,
    repoUrl: meta.repoUrl,
    branch: meta.branch,
    baseBranch: meta.baseBranch,
    head,
    tree,
    mergeBase: mb,
    ahead,
    behind,
    uncommitted,
    changedFiles: files,
    deps: depsState(meta),
    prewarm: prewarmInfo(meta.workspaceId),
  };
}

const PREWARM_EXPECTED_SEC = 140;

function prewarmInfo(id) {
  const job = verifyJobs.get(id);
  if (!job?.prewarm) return { running: false, elapsedSec: 0, expectedSec: PREWARM_EXPECTED_SEC, progress: 1 };
  const elapsedSec = Math.max(0, Math.round((Date.now() - job.startedAt) / 1000));
  return {
    running: true,
    elapsedSec,
    expectedSec: PREWARM_EXPECTED_SEC,
    progress: Math.min(0.95, elapsedSec / PREWARM_EXPECTED_SEC),
  };
}

async function commitAll(meta, message, author = {}) {
  const dir = wsDir(meta.workspaceId);
  await stageAll(dir);
  const quiet = await git(dir, ['diff', '--cached', '--quiet']);
  if (quiet.code === 0) return { committed: false, head: (await gitOk(dir, ['rev-parse', 'HEAD'])).trim() };
  const name = String(author.name || 'Etholys ANVIL').slice(0, 80).replace(/[<>\n]/g, '');
  const email = String(author.email || 'anvil@etholys.com').slice(0, 120).replace(/[<>\n\s]/g, '');
  await gitOk(dir, [
    '-c', `user.name=${name}`,
    '-c', `user.email=${email}`,
    'commit', '--no-verify', '-q', '-m', String(message || 'anvil: work in progress').slice(0, 2000),
  ]);
  return { committed: true, head: (await gitOk(dir, ['rev-parse', 'HEAD'])).trim() };
}

// ---- tools ----------------------------------------------------------------------
function guardPath(meta, rel, { write = false } = {}) {
  const root = wsDir(meta.workspaceId);
  const r = resolveInside(root, rel);
  if (r.rel !== '.' && isDeniedPath(r.rel)) {
    throw Object.assign(new Error(`path not allowed: ${r.rel}`), { status: 403 });
  }
  if (write && r.rel === '.') throw Object.assign(new Error('path required'), { status: 400 });
  // Reject symlinks escaping the workspace.
  try {
    const real = fs.realpathSync(r.abs);
    if (real !== root && !real.startsWith(root + path.sep)) {
      throw Object.assign(new Error('path resolves outside workspace'), { status: 403 });
    }
  } catch (e) {
    if (e.status) throw e;
  }
  return r;
}

async function readFileTool(meta, body) {
  const { abs, rel } = guardPath(meta, body.path);
  const st = await fsp.stat(abs).catch(() => null);
  if (!st) throw Object.assign(new Error(`file not found: ${rel}`), { status: 404 });
  if (st.isDirectory()) throw Object.assign(new Error(`is a directory: ${rel}`), { status: 400 });
  if (st.size > MAX_READ_BYTES) throw Object.assign(new Error(`file too large (${st.size} bytes)`), { status: 413 });
  const buf = await fsp.readFile(abs);
  if (buf.subarray(0, 8000).includes(0)) throw Object.assign(new Error('binary file'), { status: 415 });
  const lines = buf.toString('utf8').split('\n');
  const offset = Math.max(1, Number(body.offset) || 1);
  const limit = Math.min(2000, Math.max(1, Number(body.limit) || 800));
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  return {
    path: rel,
    totalLines: lines.length,
    offset,
    returnedLines: slice.length,
    content: slice.map((l, i) => `${String(offset + i).padStart(6)}|${l}`).join('\n'),
  };
}

async function writeFileTool(meta, body) {
  const { abs, rel } = guardPath(meta, body.path, { write: true });
  const content = String(body.content ?? '');
  if (Buffer.byteLength(content) > MAX_READ_BYTES) throw Object.assign(new Error('content too large'), { status: 413 });
  const existed = fs.existsSync(abs);
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, content);
  return { ok: true, path: rel, created: !existed, bytes: Buffer.byteLength(content) };
}

async function editFileTool(meta, body) {
  const { abs, rel } = guardPath(meta, body.path, { write: true });
  const cur = await fsp.readFile(abs, 'utf8').catch(() => null);
  if (cur == null) throw Object.assign(new Error(`file not found: ${rel}`), { status: 404 });
  const { content, replacements } = applyStrReplace(cur, body.old_string, String(body.new_string ?? ''), body.replace_all === true);
  await fsp.writeFile(abs, content);
  return { ok: true, path: rel, replacements };
}

async function deleteFileTool(meta, body) {
  const { abs, rel } = guardPath(meta, body.path, { write: true });
  const st = await fsp.stat(abs).catch(() => null);
  if (!st) throw Object.assign(new Error(`file not found: ${rel}`), { status: 404 });
  if (st.isDirectory()) throw Object.assign(new Error('refusing to delete directories'), { status: 400 });
  await fsp.unlink(abs);
  return { ok: true, path: rel, deleted: true };
}

async function listDirTool(meta, body) {
  const { abs, rel } = guardPath(meta, body.path || '.');
  const depth = Math.min(4, Math.max(1, Number(body.depth) || 1));
  const entries = [];
  async function walk(dir, prefix, d) {
    if (entries.length >= 600) return;
    const items = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const it of items) {
      if (it.name === '.git' || it.name === 'node_modules' || it.name === '.next') continue;
      const p = prefix ? `${prefix}/${it.name}` : it.name;
      const isDir = it.isDirectory();
      entries.push(isDir ? `${p}/` : p);
      if (entries.length >= 600) return;
      if (isDir && d < depth) await walk(path.join(dir, it.name), p, d + 1);
    }
  }
  await walk(abs, rel === '.' ? '' : rel, 1);
  return { path: rel, entries, truncated: entries.length >= 600 };
}

const RG_EXCLUDES = ['--hidden', '-g', '!.git', '-g', '!node_modules', '-g', '!.next', '-g', '!.env', '-g', '!.env.*', '-g', '!*.pem', '-g', '!*.key'];

async function globTool(meta, body) {
  const { abs, rel } = guardPath(meta, body.path || '.');
  const pattern = String(body.pattern || '');
  if (!pattern) throw Object.assign(new Error('pattern required'), { status: 400 });
  const r = await run('rg', ['--files', ...RG_EXCLUDES, '-g', pattern, '.'], { cwd: abs, timeoutMs: 30_000 });
  const files = r.stdout
    .split('\n')
    .filter(Boolean)
    .map((f) => (rel === '.' ? f.replace(/^\.\//, '') : `${rel}/${f.replace(/^\.\//, '')}`))
    .sort();
  return { pattern, files: files.slice(0, 300), total: files.length, truncated: files.length > 300 };
}

async function grepTool(meta, body) {
  const { abs, rel } = guardPath(meta, body.path || '.');
  const pattern = String(body.pattern || '');
  if (!pattern) throw Object.assign(new Error('pattern required'), { status: 400 });
  const args = ['--line-number', '--no-heading', '--color', 'never', '--max-columns', '300', '--max-count', '40', ...RG_EXCLUDES];
  if (body.case_insensitive) args.push('-i');
  if (body.glob) args.push('-g', String(body.glob));
  const ctx = Math.min(5, Math.max(0, Number(body.context) || 0));
  if (ctx) args.push('-C', String(ctx));
  if (body.files_only) args.push('-l');
  args.push('-e', pattern, '.');
  const r = await run('rg', args, { cwd: abs, timeoutMs: 30_000 });
  if (r.code > 1) throw Object.assign(new Error(r.stderr.slice(0, 500) || 'rg failed'), { status: 400 });
  const max = Math.min(400, Math.max(1, Number(body.max_results) || 150));
  let lines = r.stdout.split('\n').filter(Boolean);
  const total = lines.length;
  lines = lines.slice(0, max).map((l) => {
    const s = l.replace(/^\.\//, '');
    return rel === '.' ? s : `${rel}/${s}`;
  });
  return { pattern, matches: lines.join('\n'), totalLines: total, truncated: total > max };
}

async function execTool(meta, body, ctx = {}) {
  const command = String(body.command || '').trim();
  if (!command) throw Object.assign(new Error('command required'), { status: 400 });
  if (command.length > 8000) throw Object.assign(new Error('command too long'), { status: 400 });
  const { abs } = guardPath(meta, body.cwd || '.');
  const timeoutMs = Math.min(EXEC_MAX_MS, Math.max(1000, Number(body.timeoutMs) || EXEC_DEFAULT_MS));
  await linkDeps(meta).catch(() => {});
  const r = await withExecSlot(() =>
    run('bash', ['-c', command], { cwd: abs, timeoutMs, maxOut: 300_000, workspaceId: meta.workspaceId, signal: ctx.signal }),
  );
  const combined = (r.stdout + (r.stderr ? (r.stdout ? '\n' : '') + r.stderr : '')).trim();
  const { text, truncated } = capOutput(combined, Math.min(120_000, Number(body.maxOutput) || 60_000));
  return { exitCode: r.code, timedOut: r.timedOut, cancelled: r.cancelled === true, durationMs: r.durationMs, output: text, truncated };
}

async function diffTool(meta, body) {
  const dir = wsDir(meta.workspaceId);
  await stageAll(dir);
  const mb = (await mergeBase(meta)) || 'HEAD';
  const args = ['diff', '--cached', '--no-color', '--no-renames', mb];
  if (body.path) {
    const { rel } = guardPath(meta, body.path);
    args.push('--', rel);
  }
  const stat = await gitOk(dir, [...args.slice(0, 5), '--stat', ...args.slice(5)]);
  const patch = body.statOnly ? '' : await gitOk(dir, args);
  const { text, truncated } = capOutput(patch, Math.min(400_000, Number(body.maxBytes) || 200_000));
  return { base: mb, stat, patch: text, truncated, files: await changedFiles(meta) };
}

const TS_ERROR_RE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;

/** Tree + head + changed files, taken under the workspace lock (git index writes). */
function snapshotTree(meta) {
  const dir = wsDir(meta.workspaceId);
  return withLock(`ws:${meta.workspaceId}`, async () => {
    const files = await changedFiles(meta);
    return {
      files,
      tree: (await gitOk(dir, ['write-tree'])).trim(),
      head: (await gitOk(dir, ['rev-parse', 'HEAD'])).trim(),
    };
  });
}

// One verify per workspace at a time: concurrent callers (UI, agent, publish) share the result.
const verifyJobs = new Map();

function verifyTool(meta, body, ctx = {}) {
  const id = meta.workspaceId;
  const running = verifyJobs.get(id);
  if (running) {
    // A background prewarm only fills the tsc cache: real verifies run fresh right after it.
    if (running.prewarm && !body.prewarm) return running.promise.catch(() => {}).then(() => verifyTool(meta, body, ctx));
    return running.promise;
  }
  const promise = verifyOnce(meta, body, ctx).finally(() => verifyJobs.delete(id));
  verifyJobs.set(id, { promise, prewarm: body.prewarm === true, startedAt: Date.now() });
  return promise;
}

/**
 * tsc buildinfo lives inside the workspace app so its relative paths are identical for every
 * workspace (/data/ws/<id>/<depsDir> → ../../../../cache/deps/<key>); a new workspace starts from
 * the last warm one for the same lockfile and only rechecks what differs.
 */
function buildInfoPaths(meta, key) {
  return {
    own: path.join(wsDir(meta.workspaceId), meta.depsDir, '.anvil-verify.tsbuildinfo.anvil'),
    warm: path.join(CACHE, 'tsbuild', `warm-${key}-${meta.depsDir.replace(/[^A-Za-z0-9]/g, '_')}.tsbuildinfo`),
  };
}

async function seedBuildInfo(meta, key) {
  const p = buildInfoPaths(meta, key);
  if (fs.existsSync(p.own) || !fs.existsSync(p.warm)) return false;
  await fsp.copyFile(p.warm, p.own);
  return true;
}

async function saveWarmBuildInfo(meta, key) {
  const p = buildInfoPaths(meta, key);
  if (!fs.existsSync(p.own)) return;
  const tmp = `${p.warm}.${process.pid}.tmp`;
  await fsp.copyFile(p.own, tmp);
  await fsp.rename(tmp, p.warm);
}

async function verifyOnce(meta, body, ctx) {
  const st = depsState(meta);
  if (st.state === 'none') {
    return { ok: false, pending: false, log: 'no package-lock.json in depsDir — cannot typecheck', changedFiles: [] };
  }
  if (st.state !== 'ready') {
    await startDepsInstall(meta);
    return {
      ok: false,
      pending: true,
      log: `dependencies ${st.state === 'error' ? 'failed — retrying install' : 'installing'} (first run takes ~3-8 min). Retry verify shortly.\n${st.log || ''}`,
      changedFiles: [],
    };
  }
  await linkDeps(meta);
  const dir = wsDir(meta.workspaceId);
  const proj = path.join(dir, meta.depsDir);
  const depsRoot = path.join(CACHE, 'deps', st.key);
  const env = sandboxEnv({ NODE_OPTIONS: '--max-old-space-size=2048' });

  // Regenerate Prisma client if this workspace changed the schema.
  const wsSchema = path.join(proj, 'prisma', 'schema.prisma');
  if (fs.existsSync(wsSchema)) {
    const want = schemaSha(wsSchema);
    const have = await fsp.readFile(path.join(depsRoot, '.prisma-schema-sha'), 'utf8').catch(() => '');
    if (want && want !== have) {
      await run('npx', ['--no-install', 'prisma', 'generate', '--schema', wsSchema], { cwd: depsRoot, env, timeoutMs: 300_000 });
      await fsp.writeFile(path.join(depsRoot, '.prisma-schema-sha'), want);
    }
  }

  const seeded = await seedBuildInfo(meta, st.key).catch(() => false);
  const tsc = path.join(depsRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  const buildInfo = buildInfoPaths(meta, st.key).own;
  // tsc (~1.5-2 GB) never overlaps a preview `next build` or a production web build.
  const waitStart = Date.now();
  let release;
  try {
    release = await acquireHeavy(DATA, { kind: 'verify', owner: 'anvil-runner', label: meta.workspaceId }, { signal: ctx.signal });
  } catch (e) {
    if (e?.cancelled) return { ok: false, pending: false, cancelled: true, changedFiles: [], log: 'verify cancelled by user' };
    throw e;
  }
  const waitedSec = Math.round((Date.now() - waitStart) / 1000);
  let before;
  let r;
  try {
    before = await snapshotTree(meta);
    r = await withExecSlot(() =>
      run('node', [tsc, '--noEmit', '-p', 'tsconfig.json', '--incremental', '--tsBuildInfoFile', buildInfo, '--pretty', 'false'], {
        cwd: proj,
        env,
        timeoutMs: 900_000,
        maxOut: 2_000_000,
        workspaceId: meta.workspaceId,
        signal: ctx.signal,
      }),
    );
  } finally {
    release();
  }
  if (r.cancelled) {
    return { ok: false, pending: false, cancelled: true, changedFiles: before.files.map((f) => f.path), log: 'verify cancelled by user' };
  }
  if (!r.timedOut && (r.code === 0 || r.code === 2)) await saveWarmBuildInfo(meta, st.key).catch(() => {});
  const out = `${r.stdout}\n${r.stderr}`;
  const prefix = meta.depsDir === '.' ? '' : `${meta.depsDir}/`;
  const errors = [];
  for (const line of out.split('\n')) {
    const m = line.match(TS_ERROR_RE);
    if (m) errors.push({ file: prefix + m[1].replace(/\\/g, '/'), line: Number(m[2]), code: m[4], message: m[5].slice(0, 300) });
  }
  const changedSet = new Set(before.files.filter((f) => f.status !== 'D').map((f) => f.path));
  const errorsInChanged = errors.filter((e) => changedSet.has(e.file));
  const crashed = r.timedOut || (r.code !== 0 && errors.length === 0);
  const tscOk = !crashed && errorsInChanged.length === 0;
  const tests = body.tests === false ? null : await runRelevantTests(meta, proj, [...changedSet], env, ctx);
  const after = await snapshotTree(meta);
  // Files edited while tsc ran: the result does not describe the current tree.
  const changedDuring = after.tree !== before.tree;
  const ok = tscOk && (!tests || tests.ok) && !changedDuring;
  const summary = [
    `tsc exit=${r.code}${r.timedOut ? ' (timeout)' : ''} in ${Math.round(r.durationMs / 1000)}s${seeded ? ' (incremental from warm cache)' : ''}${
      waitedSec >= 2 ? ` · waited ${waitedSec}s for a free heavy-work slot` : ''
    }`,
    `errors total=${errors.length} · in changed files=${errorsInChanged.length} · changed files=${changedSet.size}`,
    ...errorsInChanged.slice(0, 60).map((e) => `${e.file}:${e.line} ${e.code} ${e.message}`),
    errors.length > errorsInChanged.length ? `(${errors.length - errorsInChanged.length} pre-existing errors outside changed files ignored)` : '',
    crashed ? capOutput(out, 6000).text : '',
    tests ? tests.summary : '',
    changedDuring ? 'workspace changed while verify was running — run verify again' : '',
  ]
    .filter(Boolean)
    .join('\n');
  return {
    ok,
    pending: false,
    exitCode: r.code,
    timedOut: r.timedOut,
    totalErrors: errors.length,
    errorsInChanged,
    changedFiles: [...changedSet],
    tests: tests ? { ok: tests.ok, files: tests.files, pass: tests.pass, fail: tests.fail } : null,
    timing: { tscSec: Math.round(r.durationMs / 1000), waitedSec, seededFromWarm: seeded },
    tree: before.tree,
    head: before.head,
    log: summary,
  };
}

/** Unit tests relevant to the diff (tests/<area>/*.test.ts) via `tsx --test`. */
async function runRelevantTests(meta, proj, changedPaths, env, ctx = {}) {
  const prefix = meta.depsDir === '.' ? '' : `${meta.depsDir}/`;
  if (!fs.existsSync(path.join(proj, 'tests'))) return { ok: true, files: [], summary: 'tests: no tests/ folder' };
  const ls = await run('rg', ['--files', '-g', '*.test.ts', '-g', '*.test.tsx', 'tests'], { cwd: proj, timeoutMs: 30_000 });
  const existing = ls.stdout.split('\n').map((s) => s.trim().replace(/^\.\//, '')).filter(Boolean);
  const files = selectRelevantTests(changedPaths, existing, prefix);
  if (!files.length) return { ok: true, files: [], summary: 'tests: none relevant to the changed files' };
  const r = await withExecSlot(() =>
    run('npx', ['--no-install', 'tsx', '--test', ...files], {
      cwd: proj,
      env,
      timeoutMs: 600_000,
      maxOut: 400_000,
      workspaceId: meta.workspaceId,
      signal: ctx.signal,
    }),
  );
  const out = `${r.stdout}\n${r.stderr}`;
  const num = (re) => Number((out.match(re) || [])[1] || 0);
  const pass = num(/^# pass (\d+)/m);
  const fail = num(/^# fail (\d+)/m);
  const ok = r.code === 0 && !r.timedOut;
  const summary = [
    `tests ${ok ? 'OK' : 'FAILED'}: ${files.length} file(s) · pass=${pass} fail=${fail}${r.timedOut ? ' (timeout)' : ''} in ${Math.round(r.durationMs / 1000)}s`,
    ...files.map((f) => `  ${prefix}${f}`),
    ok ? '' : capOutput(out, 8000).text,
  ]
    .filter(Boolean)
    .join('\n');
  return { ok, files, pass, fail, summary };
}

async function syncBaseTool(meta, body) {
  const dir = wsDir(meta.workspaceId);
  const repo = parseGithubUrl(meta.repoUrl);
  await commitAll(meta, body.message || 'anvil: checkpoint before syncing base', body.author);
  await fetchBase(path.join(REPOS, meta.repoKey), repo, meta.baseBranch);
  const before = (await gitOk(dir, ['rev-parse', 'HEAD'])).trim();
  const m = await git(dir, ['-c', 'user.name=Etholys ANVIL', '-c', 'user.email=anvil@etholys.com', 'merge', '--no-edit', `refs/remotes/origin/${meta.baseBranch}`]);
  if (m.code !== 0) {
    const conflicts = (await git(dir, ['diff', '--name-only', '--diff-filter=U'])).stdout.split('\n').filter(Boolean);
    await git(dir, ['merge', '--abort']);
    return { ok: false, conflicts, log: (m.stdout + m.stderr).slice(-3000) };
  }
  const after = (await gitOk(dir, ['rev-parse', 'HEAD'])).trim();
  return { ok: true, merged: before !== after, head: after, conflicts: [] };
}

async function pushTool(meta, body) {
  if (!meta.branch.startsWith('anvil/')) throw Object.assign(new Error('only anvil/* branches can be pushed'), { status: 403 });
  const dir = wsDir(meta.workspaceId);
  await commitAll(meta, body.message || 'anvil: changes', body.author);
  await assertSafeGitConfig(path.join(REPOS, meta.repoKey));
  const repo = parseGithubUrl(meta.repoUrl);
  const r = await gitNet(dir, ['push', '--no-verify', repo.url, `HEAD:refs/heads/${meta.branch}`]);
  if (r.code !== 0) throw Object.assign(new Error(`push failed: ${r.stderr.slice(-1200)}`), { status: 502 });
  return { ok: true, branch: meta.branch, head: (await gitOk(dir, ['rev-parse', 'HEAD'])).trim() };
}

// ---- checkpoints (undo an agent turn) ------------------------------------------------
// A checkpoint is a commit of the full working tree (index staged with add -A) kept under
// refs/anvil/checkpoints/<workspace>/<ms>; restoring resets index + files to that tree.
const CHECKPOINTS_KEPT = 60;
const SHA_RE = /^[0-9a-f]{40}$/;

function checkpointPrefix(meta) {
  return `refs/anvil/checkpoints/${meta.workspaceId}/`;
}

async function listCheckpointRefs(meta) {
  const r = await git(wsDir(meta.workspaceId), ['for-each-ref', '--sort=refname', '--format=%(refname) %(objectname)', checkpointPrefix(meta)]);
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [ref, sha] = l.split(' ');
      return { ref, sha };
    });
}

async function checkpointTool(meta, body) {
  const dir = wsDir(meta.workspaceId);
  await stageAll(dir);
  const tree = (await gitOk(dir, ['write-tree'])).trim();
  const head = (await gitOk(dir, ['rev-parse', 'HEAD'])).trim();
  const label = String(body.label || 'checkpoint').replace(/[\r\n]+/g, ' ').slice(0, 200);
  const commit = (
    await gitOk(dir, ['-c', 'user.name=Etholys ANVIL', '-c', 'user.email=anvil@etholys.com', 'commit-tree', tree, '-p', head, '-m', `anvil checkpoint: ${label}`])
  ).trim();
  await gitOk(dir, ['update-ref', `${checkpointPrefix(meta)}${String(Date.now()).padStart(15, '0')}`, commit]);
  const refs = await listCheckpointRefs(meta);
  for (const old of refs.slice(0, Math.max(0, refs.length - CHECKPOINTS_KEPT))) {
    await git(dir, ['update-ref', '-d', old.ref]);
  }
  return { checkpoint: commit, tree, head };
}

async function restoreTool(meta, body) {
  const sha = String(body.checkpoint || '');
  if (!SHA_RE.test(sha)) throw Object.assign(new Error('invalid checkpoint'), { status: 400 });
  const refs = await listCheckpointRefs(meta);
  if (!refs.some((r) => r.sha === sha)) throw Object.assign(new Error('checkpoint not found for this workspace'), { status: 404 });
  // Safety net: the state being replaced becomes a checkpoint too (undo the undo).
  const before = await checkpointTool(meta, { label: 'before restore' });
  const dir = wsDir(meta.workspaceId);
  await gitOk(dir, ['read-tree', '-u', '--reset', `${sha}^{tree}`]);
  return { ok: true, restored: sha, previous: before.checkpoint, ...(await workspaceStatus(meta)) };
}

async function removeWorkspace(meta) {
  const baseDir = path.join(REPOS, meta.repoKey);
  await commitAll(meta, 'anvil: final checkpoint before removing workspace').catch(() => {});
  for (const r of await listCheckpointRefs(meta).catch(() => [])) await git(baseDir, ['update-ref', '-d', r.ref]);
  await git(baseDir, ['worktree', 'remove', '--force', wsDir(meta.workspaceId)]);
  await fsp.rm(metaPath(meta.workspaceId), { force: true });
  closeTerminal(meta.workspaceId, 'workspace removed');
  return { ok: true, removed: meta.workspaceId, branchKept: meta.branch };
}

/** Remove worktrees idle longer than maxIdleDays (branch + commits stay in the base repo). */
async function cleanupIdleWorkspaces({ maxIdleDays = WS_IDLE_DAYS, dryRun = false } = {}) {
  const cutoff = Date.now() - maxIdleDays * 86_400_000;
  const removed = [];
  const kept = [];
  for (const f of await fsp.readdir(WS).catch(() => [])) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -5);
    if (!isValidWorkspaceId(id)) continue;
    const st = await fsp.stat(metaPath(id)).catch(() => null);
    if (!st) continue;
    const idleDays = Math.round(((Date.now() - st.mtimeMs) / 86_400_000) * 10) / 10;
    if (st.mtimeMs >= cutoff) {
      kept.push({ id, idleDays });
      continue;
    }
    if (dryRun) {
      removed.push({ id, idleDays, dryRun: true });
      continue;
    }
    try {
      const meta = JSON.parse(await fsp.readFile(metaPath(id), 'utf8'));
      await withLock(`ws:${id}`, () => removeWorkspace(meta));
      removed.push({ id, idleDays });
      console.log(`[anvil-runner] cleanup: removed idle workspace ${id} (${idleDays} d)`);
    } catch (e) {
      console.error('[anvil-runner] cleanup failed', id, e?.message || e);
    }
  }
  return { maxIdleDays, removed, kept };
}

setInterval(() => {
  cleanupIdleWorkspaces().catch((e) => console.error('[anvil-runner] cleanup', e?.message || e));
}, 6 * 3600_000).unref();

setInterval(() => {
  for (const id of reapTerminals()) console.log(`[anvil-runner] terminal closed (idle/lifetime): ${id}`);
}, 60_000).unref();

async function termOpen(meta, body) {
  await linkDeps(meta).catch(() => {});
  const { abs } = guardPath(meta, body.cwd || '.');
  return openTerminal(meta.workspaceId, { cwd: abs, env: sandboxEnv(), cols: body.cols, rows: body.rows });
}

const ACTIONS = {
  status: (m) => workspaceStatus(m),
  read: readFileTool,
  write: writeFileTool,
  edit: editFileTool,
  delete: deleteFileTool,
  list: listDirTool,
  glob: globTool,
  grep: grepTool,
  exec: execTool,
  diff: diffTool,
  verify: verifyTool,
  commit: async (m, b) => commitAll(m, b.message, b.author),
  'sync-base': syncBaseTool,
  push: pushTool,
  deps: async (m) => startDepsInstall(m),
  remove: (m) => removeWorkspace(m),
  cancel: async (m) => cancelWorkspaceCommands(m.workspaceId),
  checkpoint: checkpointTool,
  restore: restoreTool,
  'term-open': termOpen,
  'term-input': async (m, b) => writeTerminal(m.workspaceId, b.termId, b.data),
  'term-resize': async (m, b) => resizeTerminal(m.workspaceId, b.termId, b.cols, b.rows),
  'term-close': async (m) => closeTerminal(m.workspaceId, 'closed by user'),
  'term-info': async (m) => terminalInfo(m.workspaceId),
};
// verify takes the lock itself only around its git sections (tsc runs unlocked).
const MUTATING = new Set(['write', 'edit', 'delete', 'commit', 'sync-base', 'push', 'remove', 'status', 'diff', 'checkpoint', 'restore']);

/** Long-lived raw output stream of the workspace terminal (chunked). */
function streamTerminal(meta, body, req, res) {
  const info = terminalInfo(meta.workspaceId);
  if (!info.open) return send(res, 404, { error: 'terminal not open' });
  if (body.termId && body.termId !== info.termId) return send(res, 409, { error: 'terminal was restarted — reconnect' });
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.flushHeaders?.();
  const unsubscribe = subscribeTerminal(
    meta.workspaceId,
    info.termId,
    { write: (buf) => res.write(buf), end: () => res.end() },
    { replay: body.replay !== false },
  );
  req.on('close', () => unsubscribe());
}

// ---- http -----------------------------------------------------------------------
function authOk(req) {
  const h = String(req.headers.authorization || '');
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const a = Buffer.from(token);
  const b = Buffer.from(RUNNER_SECRET);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function send(res, status, body) {
  if (res.anvilKeepalive) {
    clearInterval(res.anvilKeepalive);
    res.end(JSON.stringify({ __anvil: 1, status, body }));
    return;
  }
  const s = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
}

/**
 * Node's fetch (undici) drops responses whose headers take > 300 s (first verify on a fresh
 * workspace can). Opt-in: headers now, a space every 20 s (valid leading JSON whitespace),
 * real status inside an envelope.
 */
function startKeepalive(req, res) {
  if (req.headers['x-anvil-keepalive'] !== '1') return;
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.anvilKeepalive = setInterval(() => res.write(' '), 20_000);
  res.on('close', () => clearInterval(res.anvilKeepalive));
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(c);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://runner');
  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, { ok: true, version: VERSION, github: !!GITHUB_TOKEN });
    }
    if (!authOk(req)) return send(res, 401, { error: 'unauthorized' });
    if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
    const body = await readBody(req);
    if (!url.pathname.endsWith('/term-stream')) startKeepalive(req, res);

    if (url.pathname === '/v1/workspaces/ensure') {
      return send(res, 200, await ensureWorkspace(body));
    }
    if (url.pathname === '/v1/maintenance/cleanup') {
      return send(res, 200, await cleanupIdleWorkspaces({ maxIdleDays: Number(body.maxIdleDays) || WS_IDLE_DAYS, dryRun: body.dryRun === true }));
    }
    const m = url.pathname.match(/^\/v1\/workspaces\/([A-Za-z0-9_-]+)\/([a-z-]+)$/);
    if (!m || (!ACTIONS[m[2]] && m[2] !== 'term-stream')) return send(res, 404, { error: 'not found' });
    const meta = await loadMeta(m[1]);
    if (m[2] === 'term-stream') return streamTerminal(meta, body, req, res);
    // Caller gone (web aborted the fetch, e.g. Stop) → kill the command it started.
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) ac.abort();
    });
    const fn = () => ACTIONS[m[2]](meta, body, { signal: ac.signal });
    const result = MUTATING.has(m[2]) ? await withLock(`ws:${meta.workspaceId}`, fn) : await fn();
    if (res.destroyed) return;
    return send(res, 200, result);
  } catch (e) {
    const status = Number(e?.status) || (e instanceof SyntaxError ? 400 : 500);
    if (status >= 500) console.error('[anvil-runner]', req.method, url.pathname, e?.stack || e);
    return send(res, status, { error: String(e?.message || e).slice(0, 2000) });
  }
});

server.requestTimeout = 0;
server.headersTimeout = 60_000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`[anvil-runner] v${VERSION} listening on :${PORT} (github token: ${GITHUB_TOKEN ? 'yes' : 'no'})`);
});
