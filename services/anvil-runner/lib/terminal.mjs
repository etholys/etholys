// Interactive shell per workspace: bash inside a real PTY via util-linux `script` (no native deps).
// Output is kept in a ring buffer (replayed on reconnect) and fanned out to live subscribers.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';

export const TERM_MAX = Math.max(1, Number(process.env.ANVIL_TERM_MAX || 3));
export const TERM_IDLE_MS = Math.max(60_000, Number(process.env.ANVIL_TERM_IDLE_MIN || 20) * 60_000);
export const TERM_MAX_LIFETIME_MS = 4 * 3600_000;
export const TERM_BUFFER_BYTES = 256 * 1024;
const MAX_INPUT_BYTES = 64 * 1024;

export function clampSize(cols, rows) {
  const c = Math.min(400, Math.max(20, Math.floor(Number(cols) || 120)));
  const r = Math.min(200, Math.max(5, Math.floor(Number(rows) || 30)));
  return { cols: c, rows: r };
}

/** Keeps the last `max` bytes of output. */
export class RingBuffer {
  constructor(max = TERM_BUFFER_BYTES) {
    this.max = max;
    this.chunks = [];
    this.size = 0;
  }
  push(buf) {
    this.chunks.push(buf);
    this.size += buf.length;
    while (this.size > this.max && this.chunks.length > 1) this.size -= this.chunks.shift().length;
    if (this.size > this.max) {
      const only = this.chunks[0];
      this.chunks[0] = only.subarray(only.length - this.max);
      this.size = this.chunks[0].length;
    }
  }
  snapshot() {
    return Buffer.concat(this.chunks);
  }
}

const terms = new Map(); // workspaceId -> term

function descendants(pid) {
  // Direct children only is enough: script -> bash.
  try {
    return fs
      .readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

function ptyOf(pid) {
  try {
    const p = fs.readlinkSync(`/proc/${pid}/fd/0`);
    return p.startsWith('/dev/pts/') ? p : null;
  } catch {
    return null;
  }
}

function applySize(term) {
  const shellPid = descendants(term.child.pid)[0];
  const pty = shellPid ? ptyOf(shellPid) : null;
  if (!pty) return false;
  // TIOCSWINSZ on the slave; the kernel sends SIGWINCH to the foreground job.
  execFile('stty', ['-F', pty, 'cols', String(term.cols), 'rows', String(term.rows)], () => {});
  return true;
}

export function terminalInfo(workspaceId) {
  const t = terms.get(workspaceId);
  if (!t) return { open: false };
  return { open: !t.exited, termId: t.id, cols: t.cols, rows: t.rows, startedAt: t.startedAt, subscribers: t.subs.size };
}

/**
 * Opens (or reuses) the workspace shell. `env` must already be sanitized (no secrets).
 */
export function openTerminal(workspaceId, { cwd, env, cols, rows }) {
  const cur = terms.get(workspaceId);
  if (cur && !cur.exited) {
    Object.assign(cur, clampSize(cols ?? cur.cols, rows ?? cur.rows));
    applySize(cur);
    return { termId: cur.id, reused: true };
  }
  if (cur) terms.delete(workspaceId);
  const live = [...terms.values()].filter((t) => !t.exited);
  if (live.length >= TERM_MAX) {
    const idle = live.filter((t) => t.subs.size === 0).sort((a, b) => a.lastActivity - b.lastActivity)[0];
    if (!idle) throw Object.assign(new Error(`too many open terminals (max ${TERM_MAX})`), { status: 429 });
    closeTerminal(idle.workspaceId, 'evicted (terminal limit)');
  }
  const size = clampSize(cols, rows);
  const child = spawn(
    'script',
    ['-q', '-f', '-e', '-c', `stty cols ${size.cols} rows ${size.rows} 2>/dev/null; exec bash --login -i`, '/dev/null'],
    { cwd, env: { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor', FORCE_COLOR: '1', CI: '' }, detached: true, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const term = {
    id: `${workspaceId}:${Date.now().toString(36)}`,
    workspaceId,
    child,
    ...size,
    startedAt: new Date().toISOString(),
    lastActivity: Date.now(),
    lastInput: Date.now(),
    buffer: new RingBuffer(),
    subs: new Set(),
    exited: false,
  };
  const onData = (d) => {
    term.buffer.push(d);
    term.lastActivity = Date.now();
    for (const s of term.subs) s.write(d);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('error', (e) => onData(Buffer.from(`\r\n[terminal error: ${e?.message || e}]\r\n`)));
  child.on('exit', (code) => {
    term.exited = true;
    const msg = Buffer.from(`\r\n[shell exited${code != null ? ` (${code})` : ''}]\r\n`);
    term.buffer.push(msg);
    for (const s of term.subs) {
      s.write(msg);
      s.end();
    }
    term.subs.clear();
    if (terms.get(workspaceId) === term) terms.delete(workspaceId);
  });
  terms.set(workspaceId, term);
  return { termId: term.id, reused: false };
}

function liveTerm(workspaceId, termId) {
  const t = terms.get(workspaceId);
  if (!t || t.exited) throw Object.assign(new Error('terminal not open'), { status: 404 });
  if (termId && termId !== t.id) throw Object.assign(new Error('terminal was restarted — reconnect'), { status: 409 });
  return t;
}

export function writeTerminal(workspaceId, termId, data) {
  const t = liveTerm(workspaceId, termId);
  const s = String(data ?? '');
  if (Buffer.byteLength(s) > MAX_INPUT_BYTES) throw Object.assign(new Error('input too large'), { status: 413 });
  t.lastInput = t.lastActivity = Date.now();
  t.child.stdin.write(s);
  return { ok: true };
}

export function resizeTerminal(workspaceId, termId, cols, rows) {
  const t = liveTerm(workspaceId, termId);
  Object.assign(t, clampSize(cols, rows));
  return { ok: applySize(t), cols: t.cols, rows: t.rows };
}

/** `sink` = { write(buf), end() }. Returns an unsubscribe function. */
export function subscribeTerminal(workspaceId, termId, sink, { replay = true } = {}) {
  const t = liveTerm(workspaceId, termId);
  if (replay) {
    const snap = t.buffer.snapshot();
    if (snap.length) sink.write(snap);
  }
  t.subs.add(sink);
  return () => t.subs.delete(sink);
}

export function closeTerminal(workspaceId, reason = 'closed') {
  const t = terms.get(workspaceId);
  if (!t) return { ok: true, closed: false };
  terms.delete(workspaceId);
  if (!t.exited) {
    const msg = Buffer.from(`\r\n[terminal ${reason}]\r\n`);
    for (const s of t.subs) s.write(msg);
    try {
      process.kill(-t.child.pid, 'SIGKILL');
    } catch {
      try {
        t.child.kill('SIGKILL');
      } catch {
        /* gone */
      }
    }
  }
  return { ok: true, closed: true };
}

/** Idle / lifetime reaper. */
export function reapTerminals(now = Date.now()) {
  const closed = [];
  for (const t of [...terms.values()]) {
    if (t.exited) continue;
    const idle = t.subs.size === 0 && now - t.lastInput > TERM_IDLE_MS;
    const tooOld = now - Date.parse(t.startedAt) > TERM_MAX_LIFETIME_MS;
    if (idle || tooOld) {
      closeTerminal(t.workspaceId, idle ? 'closed after idle timeout' : 'closed (max lifetime)');
      closed.push(t.workspaceId);
    }
  }
  return closed;
}
