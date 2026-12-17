import 'server-only';

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { cookies } from 'next/headers';
import { decode as decodeJwt } from 'next-auth/jwt';

export const ACCOUNT_JAR_MAX = 5;
export const ACCOUNT_JAR_COOKIE = 'etholys.accounts';

export type JarAccount = {
  userId: string;
  email: string;
  name: string | null;
  image: string | null;
  /** Raw NextAuth session JWT (JWE). */
  token: string;
  addedAt: number;
};

export type AccountJar = {
  v: 1;
  accounts: JarAccount[];
};

function secret(): string {
  const s = process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET || '';
  if (!s) throw new Error('NEXTAUTH_SECRET missing');
  return s;
}

function jarKey(): Buffer {
  return createHash('sha256').update(`etholys-account-jar:v1:${secret()}`).digest();
}

export function isSecureAuthCookies(): boolean {
  if (process.env.NEXTAUTH_URL?.startsWith('https://')) return true;
  if (process.env.VERCEL) return true;
  return process.env.NODE_ENV === 'production';
}

export function sessionCookieName(): string {
  return isSecureAuthCookies()
    ? '__Secure-next-auth.session-token'
    : 'next-auth.session-token';
}

export function encryptJar(jar: AccountJar): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', jarKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(jar), 'utf8');
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64url');
}

export function decryptJar(raw: string): AccountJar | null {
  try {
    const buf = Buffer.from(raw, 'base64url');
    if (buf.length < 28) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const data = buf.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', jarKey(), iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain) as AccountJar;
    if (parsed?.v !== 1 || !Array.isArray(parsed.accounts)) return null;
    return {
      v: 1,
      accounts: parsed.accounts.filter(
        (a) =>
          a &&
          typeof a.userId === 'string' &&
          typeof a.email === 'string' &&
          typeof a.token === 'string' &&
          a.token.length > 0,
      ),
    };
  } catch {
    return null;
  }
}

export function emptyJar(): AccountJar {
  return { v: 1, accounts: [] };
}

export async function readAccountJar(): Promise<AccountJar> {
  const jarCookie = (await cookies()).get(ACCOUNT_JAR_COOKIE)?.value;
  if (!jarCookie) return emptyJar();
  return decryptJar(jarCookie) ?? emptyJar();
}

export async function writeAccountJar(jar: AccountJar): Promise<void> {
  const trimmed: AccountJar = {
    v: 1,
    accounts: jar.accounts.slice(0, ACCOUNT_JAR_MAX),
  };
  const store = await cookies();
  store.set(ACCOUNT_JAR_COOKIE, encryptJar(trimmed), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isSecureAuthCookies(),
    maxAge: 60 * 60 * 24 * 90,
  });
}

export async function clearAccountJar(): Promise<void> {
  const store = await cookies();
  store.set(ACCOUNT_JAR_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isSecureAuthCookies(),
    maxAge: 0,
  });
}

export async function readRawSessionToken(): Promise<string | null> {
  const store = await cookies();
  const name = sessionCookieName();
  const direct = store.get(name)?.value;
  if (direct) return direct;
  // Chunked cookies (large JWT): next-auth.session-token.0 + .1 …
  const chunks: string[] = [];
  for (let i = 0; i < 5; i++) {
    const part = store.get(`${name}.${i}`)?.value;
    if (!part) break;
    chunks.push(part);
  }
  return chunks.length ? chunks.join('') : null;
}

export async function writeRawSessionToken(token: string): Promise<void> {
  const store = await cookies();
  const name = sessionCookieName();
  const secure = isSecureAuthCookies();
  // Clear any previous chunks
  for (let i = 0; i < 5; i++) {
    store.set(`${name}.${i}`, '', { httpOnly: true, sameSite: 'lax', path: '/', secure, maxAge: 0 });
  }
  // Prefer single cookie; chunk if oversized (~3.5KB safe)
  const maxChunk = 3500;
  if (token.length <= maxChunk) {
    store.set(name, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure,
      maxAge: 60 * 60 * 24 * 30,
    });
    return;
  }
  store.set(name, '', { httpOnly: true, sameSite: 'lax', path: '/', secure, maxAge: 0 });
  let offset = 0;
  let i = 0;
  while (offset < token.length && i < 5) {
    const slice = token.slice(offset, offset + maxChunk);
    store.set(`${name}.${i}`, slice, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure,
      maxAge: 60 * 60 * 24 * 30,
    });
    offset += maxChunk;
    i += 1;
  }
}

export async function clearRawSessionToken(): Promise<void> {
  const store = await cookies();
  const name = sessionCookieName();
  const secure = isSecureAuthCookies();
  store.set(name, '', { httpOnly: true, sameSite: 'lax', path: '/', secure, maxAge: 0 });
  for (let i = 0; i < 5; i++) {
    store.set(`${name}.${i}`, '', { httpOnly: true, sameSite: 'lax', path: '/', secure, maxAge: 0 });
  }
}

export async function decodeSessionToken(token: string) {
  return decodeJwt({ token, secret: secret() });
}

export function upsertJarAccount(jar: AccountJar, account: JarAccount): AccountJar {
  const without = jar.accounts.filter((a) => a.userId !== account.userId);
  const next = [account, ...without];
  // Keep active (just upserted) first; trim oldest beyond max
  return { v: 1, accounts: next.slice(0, ACCOUNT_JAR_MAX) };
}

export function removeJarAccount(jar: AccountJar, userId: string): AccountJar {
  return { v: 1, accounts: jar.accounts.filter((a) => a.userId !== userId) };
}

export type PublicAccount = {
  userId: string;
  email: string;
  name: string | null;
  image: string | null;
  active: boolean;
};

export async function syncCurrentIntoJar(): Promise<{
  jar: AccountJar;
  activeUserId: string | null;
  publicAccounts: PublicAccount[];
}> {
  const raw = await readRawSessionToken();
  let jar = await readAccountJar();
  let activeUserId: string | null = null;

  if (raw) {
    const payload = await decodeSessionToken(raw);
    const userId =
      (typeof payload?.id === 'string' && payload.id) ||
      (typeof payload?.sub === 'string' && payload.sub) ||
      null;
    if (userId) {
      activeUserId = userId;
      const email =
        typeof payload?.email === 'string'
          ? payload.email
          : jar.accounts.find((a) => a.userId === userId)?.email || '';
      if (email) {
        jar = upsertJarAccount(jar, {
          userId,
          email,
          name:
            typeof payload?.name === 'string'
              ? payload.name
              : jar.accounts.find((a) => a.userId === userId)?.name || null,
          image:
            typeof payload?.picture === 'string'
              ? payload.picture
              : typeof (payload as { image?: string } | null)?.image === 'string'
                ? (payload as { image?: string }).image!
                : jar.accounts.find((a) => a.userId === userId)?.image || null,
          token: raw,
          addedAt: jar.accounts.find((a) => a.userId === userId)?.addedAt ?? Date.now(),
        });
        await writeAccountJar(jar);
      }
    }
  }

  // Drop entries whose JWT no longer decodes
  const kept: JarAccount[] = [];
  for (const a of jar.accounts) {
    try {
      const p = await decodeSessionToken(a.token);
      const id =
        (typeof p?.id === 'string' && p.id) || (typeof p?.sub === 'string' && p.sub) || null;
      if (id === a.userId) kept.push(a);
    } catch {
      /* expired / invalid */
    }
  }
  if (kept.length !== jar.accounts.length) {
    jar = { v: 1, accounts: kept };
    await writeAccountJar(jar);
  }

  const publicAccounts: PublicAccount[] = jar.accounts.map((a) => ({
    userId: a.userId,
    email: a.email,
    name: a.name,
    image: a.image,
    active: a.userId === activeUserId,
  }));

  // If authenticated but somehow not in jar list (email missing), still surface active
  if (activeUserId && !publicAccounts.some((a) => a.userId === activeUserId) && raw) {
    const payload = await decodeSessionToken(raw);
    publicAccounts.unshift({
      userId: activeUserId,
      email: typeof payload?.email === 'string' ? payload.email : '',
      name: typeof payload?.name === 'string' ? payload.name : null,
      image: typeof payload?.picture === 'string' ? payload.picture : null,
      active: true,
    });
  }

  return { jar, activeUserId, publicAccounts };
}
