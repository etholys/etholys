import { createHmac } from 'node:crypto';

/**
 * Tokens do gate do live preview: `<base64url(json)>.<base64url(hmac)>`.
 * Mesmo formato que services/anvil-runner/lib/gate.mjs (o contentor de preview verifica).
 * `h` = handshake curto (query string); o contentor troca-o por um cookie `c` no host de preview.
 */
export type GatePayload = { u: string; s: string; k: 'h' | 'c'; exp: number };

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function gateKey(secret: string): Buffer {
  return createHmac('sha256', secret).update('anvil-preview-gate-v1').digest();
}

export function signGateToken(secret: string, payload: GatePayload): string {
  const body = b64url(JSON.stringify(payload));
  const mac = b64url(createHmac('sha256', gateKey(secret)).update(body).digest());
  return `${body}.${mac}`;
}

export function handshakeToken(
  secret: string,
  userId: string,
  sessionId: string,
  ttlSec = 120,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  return signGateToken(secret, { u: userId, s: sessionId, k: 'h', exp: nowSec + ttlSec });
}

export function previewOpenUrl(origin: string, token: string, nextPath = '/'): string {
  const next = nextPath.startsWith('/') && !nextPath.startsWith('//') ? nextPath : '/';
  return `${origin.replace(/\/+$/, '')}/__anvil_gate?t=${encodeURIComponent(token)}&next=${encodeURIComponent(next)}`;
}
