// Host-wide mutex for memory-heavy ANVIL work (preview `next build`, verify `tsc`), shared by the
// runner and preview containers through the /data volume. The production web deploy
// (scripts/deploy-forge-web.sh) drops `prod-web-build` in the same folder while it builds.
import fs from 'node:fs';
import path from 'node:path';

const HEARTBEAT_MS = 10_000;
const STALE_MS = 90_000;
const PROD_FLAG_MAX_AGE_MS = 45 * 60_000;

export function locksDir(dataDir) {
  return path.join(dataDir, 'locks');
}

/** Production web build in progress (flag younger than 45 min — older means a crashed deploy). */
export function prodBuildActive(dataDir, now = Date.now()) {
  try {
    const st = fs.statSync(path.join(locksDir(dataDir), 'prod-web-build'));
    return now - st.mtimeMs < PROD_FLAG_MAX_AGE_MS;
  } catch {
    return false;
  }
}

export function heavyHolder(dataDir, now = Date.now()) {
  const dir = path.join(locksDir(dataDir), 'heavy');
  try {
    const st = fs.statSync(dir);
    if (now - st.mtimeMs > STALE_MS) return null;
    const info = JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8'));
    return { ...info, ageSec: Math.round((now - Date.parse(info.since || 0)) / 1000) };
  } catch {
    return null;
  }
}

function tryAcquire(dir, info) {
  try {
    fs.mkdirSync(dir);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    let st = null;
    try {
      st = fs.statSync(dir);
    } catch {
      return false;
    }
    if (Date.now() - st.mtimeMs <= STALE_MS) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return false;
  }
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify(info));
  return true;
}

/**
 * Wait for the heavy slot (and for any production web build to finish), then hold it with a
 * heartbeat until release(). onWait(reason) is called while waiting (≤ every poll).
 */
export async function acquireHeavy(dataDir, info, opts = {}) {
  const dir = path.join(locksDir(dataDir), 'heavy');
  fs.mkdirSync(locksDir(dataDir), { recursive: true });
  const pollMs = opts.pollMs ?? 3000;
  const deadline = Date.now() + (opts.maxWaitMs ?? 30 * 60_000);
  const owner = { ...info, pid: process.pid, since: new Date().toISOString() };
  for (;;) {
    if (opts.signal?.aborted) throw Object.assign(new Error('cancelled'), { cancelled: true });
    if (prodBuildActive(dataDir)) {
      opts.onWait?.('production deploy is building — waiting so it keeps its memory');
    } else if (tryAcquire(dir, owner)) {
      break;
    } else {
      const h = heavyHolder(dataDir);
      opts.onWait?.(h ? `waiting for ${h.kind} (${h.label || h.owner}, ${h.ageSec}s)` : 'waiting for another heavy job');
    }
    if (Date.now() > deadline) throw Object.assign(new Error('timed out waiting for the heavy-work slot'), { status: 503 });
    await new Promise((r) => setTimeout(r, pollMs));
  }
  const beat = setInterval(() => {
    const now = new Date();
    try {
      fs.utimesSync(dir, now, now);
    } catch {
      /* removed as stale */
    }
  }, HEARTBEAT_MS);
  beat.unref?.();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    clearInterval(beat);
    try {
      const cur = JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8'));
      if (cur.pid === owner.pid && cur.since === owner.since && cur.kind === owner.kind) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* already gone */
    }
  };
}
