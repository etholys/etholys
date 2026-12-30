/**
 * Same-origin relative path for post-login redirects.
 * Rejects protocol-relative URLs, other hosts, and looping back to /login.
 */
export function safeCallbackPath(raw: string | null | undefined, origin?: string): string | null {
  if (!raw) return null;
  let value = String(raw).trim();
  if (!value) return null;

  try {
    if (/^https?:\/\//i.test(value)) {
      const u = new URL(value);
      if (origin && u.origin !== origin) return null;
      if (!origin && typeof window !== 'undefined' && u.origin !== window.location.origin) return null;
      value = `${u.pathname}${u.search}${u.hash}`;
    }
  } catch {
    return null;
  }

  if (!value.startsWith('/') || value.startsWith('//')) return null;
  if (value === '/login' || value.startsWith('/login?') || value.startsWith('/login/')) return null;
  return value;
}
