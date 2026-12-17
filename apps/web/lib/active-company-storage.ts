/** Client-side active company preference, namespaced per user for multi-account. */

const LEGACY_KEY = 'rc360_company';

export function companyStorageKey(userId: string | null | undefined): string {
  const id = typeof userId === 'string' ? userId.trim() : '';
  return id ? `${LEGACY_KEY}:${id}` : LEGACY_KEY;
}

export function readStoredCompanyId(userId?: string | null): string | null {
  if (typeof window === 'undefined') return null;
  const namespaced = userId ? localStorage.getItem(companyStorageKey(userId)) : null;
  if (namespaced) return namespaced;
  return localStorage.getItem(LEGACY_KEY);
}

export function writeStoredCompanyId(userId: string | null | undefined, companyId: string | null): void {
  if (typeof window === 'undefined') return;
  const key = companyStorageKey(userId);
  if (companyId) {
    localStorage.setItem(key, companyId);
    // Live cookie/key used by server license guards
    localStorage.setItem(LEGACY_KEY, companyId);
    document.cookie = `rc360_company=${encodeURIComponent(companyId)}; path=/; max-age=31536000; SameSite=Lax`;
  } else {
    localStorage.removeItem(key);
    localStorage.removeItem(LEGACY_KEY);
    document.cookie = 'rc360_company=; path=/; max-age=0; SameSite=Lax';
  }
}
