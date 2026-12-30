/** Internal routes used by middleware; they authenticate themselves and must not re-enter scope checks. */
export function isInternalApiPath(pathname: string): boolean {
  return pathname === '/api/internal' || pathname.startsWith('/api/internal/');
}

export const INTERNAL_SCOPE_FETCH_MS = 5000;

/** True when the JWT is missing the access claims that let middleware skip self-fetches. */
export function tokenMissingAccessClaims(token: {
  platformAdmin?: boolean;
  workspaceAccessMode?: string;
  forgeAccessMode?: string;
  studioAccessMode?: string;
  workAccessMode?: string;
  siepAccessMode?: string;
} | null): boolean {
  if (!token) return false;
  if (token.platformAdmin) return false;
  return !(
    token.workspaceAccessMode ||
    token.forgeAccessMode ||
    token.studioAccessMode ||
    token.workAccessMode ||
    token.siepAccessMode
  );
}
