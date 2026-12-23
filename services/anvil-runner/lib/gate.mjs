import crypto from 'node:crypto';

/**
 * Live-preview gate tokens: `<base64url(json)>.<base64url(hmac)>`.
 * Same format as apps/web/lib/lab-anvil/preview-live/gate-token.ts — keep both in sync.
 * kind `h` = short-lived handshake (query string), `c` = cookie on the preview host.
 */
export function gateKey(secret) {
  return crypto.createHmac('sha256', String(secret)).update('anvil-preview-gate-v1').digest();
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function signGateToken(secret, payload) {
  const body = b64url(JSON.stringify(payload));
  const mac = b64url(crypto.createHmac('sha256', gateKey(secret)).update(body).digest());
  return `${body}.${mac}`;
}

/** Returns the payload when signature, kind and expiry are valid; otherwise null. */
export function verifyGateToken(secret, token, kind, nowSec = Math.floor(Date.now() / 1000)) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const want = b64url(crypto.createHmac('sha256', gateKey(secret)).update(parts[0]).digest());
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;
  if (payload.k !== kind) return null;
  if (typeof payload.exp !== 'number' || payload.exp < nowSec) return null;
  if (typeof payload.s !== 'string' || !payload.s) return null;
  return payload;
}

/** Only same-origin relative redirects after the handshake. */
export function safeNextPath(raw) {
  const p = String(raw || '/');
  if (!p.startsWith('/') || p.startsWith('//') || p.startsWith('/\\') || p.includes('\n') || p.includes('\r')) return '/';
  return p.slice(0, 2000);
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

/**
 * The preview is embedded in app.etholys.com (cross-site iframe). Over https, app cookies become
 * `SameSite=None; Secure; Partitioned` so the session survives third-party-cookie blocking (CHIPS).
 */
export function rewriteSetCookie(cookie, https) {
  if (!https) return cookie;
  const parts = String(cookie)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((p) => !/^(samesite|partitioned|secure)(=|$)/i.test(p));
  return [...parts, 'Secure', 'SameSite=None', 'Partitioned'].join('; ');
}

/** `next dev` builds absolute redirects from its own listen address; map them to the public origin. */
export function rewriteLocation(location, publicOrigin, appPort) {
  if (!location) return location;
  const m = String(location).match(/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/.*)?$/i);
  if (!m) return location;
  if (m[2] && appPort && m[2] !== `:${appPort}`) return location;
  return `${publicOrigin}${m[3] || '/'}`;
}

/** Log lines that are expected inside the offline preview (no internet) — not app errors. */
export function isPreviewNoise(line) {
  return /fonts\.googleapis\.com|Google Fonts|Failed to (download|fetch) `|Browserslist|update-browserslist-db|^\s*(\S+\s+)?at .+:\d+:\d+\)?$|EAI_AGAIN|errno: |code: '|type: 'system'|^\S+\s+\}$/.test(
    String(line),
  );
}

/** Drop one cookie from a Cookie header so the previewed app never sees the gate token. */
export function stripCookie(header, name) {
  return String(header || '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith(`${name}=`))
    .join('; ');
}
