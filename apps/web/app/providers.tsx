'use client';

import { SessionProvider, useSession } from 'next-auth/react';
import type { Session } from 'next-auth';
import {
  useState,
  useEffect,
  createContext,
  useContext,
  useRef,
  type MutableRefObject,
} from 'react';
import type { Locale } from '@/lib/i18n';
import { normalizeLocale, t } from '@/lib/i18n';
import { ActiveCompanyBootstrap } from '@/components/hub/ActiveCompanyBootstrap';
import { NotificationToasts } from '@/components/notifications/NotificationToasts';
import {
  applyAppearanceToDocument,
  normalizeAppearance,
  persistAppearance,
  readStoredAppearance,
  type Appearance,
} from '@/lib/appearance';
import { readStoredCompanyId, writeStoredCompanyId } from '@/lib/active-company-storage';

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}

/** Prefer cookie (survives first paint) then localStorage — avoids FundHub chrome flashing Spanish. */
function readStoredLocale(): Locale {
  const fromCookie = readCookie('rc360_locale');
  if (fromCookie === 'es' || fromCookie === 'pt' || fromCookie === 'en') return fromCookie;
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem('rc360_locale');
    if (saved === 'es' || saved === 'pt' || saved === 'en') return saved;
  }
  return 'es';
}

interface AppContextType {
  locale: Locale;
  setLocale: (l: Locale) => void;
  /** False until client has applied stored Hub language (avoid enrich/relocalize with default es). */
  localeReady: boolean;
  appearance: Appearance;
  setAppearance: (a: Appearance) => void;
  activeCompanyId: string | null;
  setActiveCompanyId: (id: string | null) => void;
  tr: (key: string) => string;
}

const AppContext = createContext<AppContextType>({
  locale: 'es',
  setLocale: () => {},
  localeReady: false,
  appearance: 'dark',
  setAppearance: () => {},
  activeCompanyId: null,
  setActiveCompanyId: () => {},
  tr: (key: string) => key,
});

export function useApp() {
  return useContext(AppContext);
}

function CompanyPreferenceSync({
  activeCompanyId,
  setActiveCompanyId,
}: {
  activeCompanyId: string | null;
  setActiveCompanyId: (id: string | null) => void;
}) {
  const { data: session, status } = useSession();
  const userId = (session?.user as { id?: string } | undefined)?.id ?? null;
  const prevUserId = useRef<string | null>(null);

  useEffect(() => {
    if (status !== 'authenticated' || !userId) return;
    if (prevUserId.current === userId) return;
    prevUserId.current = userId;
    const saved = readStoredCompanyId(userId);
    if (saved && saved !== activeCompanyId) {
      setActiveCompanyId(saved);
      writeStoredCompanyId(userId, saved);
    } else if (activeCompanyId) {
      writeStoredCompanyId(userId, activeCompanyId);
    }
  }, [status, userId, activeCompanyId, setActiveCompanyId]);

  return null;
}

export default function Providers({
  children,
  session,
}: {
  children: React.ReactNode;
  session?: Session | null;
}) {
  const [locale, setLocale] = useState<Locale>('es');
  const [localeReady, setLocaleReady] = useState(false);
  const [appearance, setAppearanceState] = useState<Appearance>('dark');
  const [activeCompanyId, setActiveCompanyId] = useState<string | null>(null);
  const userIdRef = useRef<string | null>(null);

  useEffect(() => {
    const saved = readStoredLocale();
    setLocale(normalizeLocale(saved));
    document.cookie = `rc360_locale=${saved}; path=/; max-age=31536000; SameSite=Lax`;
    localStorage.setItem('rc360_locale', saved);
    setLocaleReady(true);
    const savedCompany = readStoredCompanyId();
    if (savedCompany) {
      setActiveCompanyId(savedCompany);
      writeStoredCompanyId(null, savedCompany);
    }
    const nextAppearance = readStoredAppearance();
    setAppearanceState(nextAppearance);
    applyAppearanceToDocument(nextAppearance);
  }, []);

  const handleSetLocale = (l: Locale) => {
    const next = normalizeLocale(l);
    setLocale(next);
    localStorage.setItem('rc360_locale', next);
    document.cookie = `rc360_locale=${next}; path=/; max-age=31536000; SameSite=Lax`;
  };

  const handleSetAppearance = (a: Appearance) => {
    const next = normalizeAppearance(a);
    setAppearanceState(next);
    persistAppearance(next);
  };

  const handleSetCompany = (id: string | null) => {
    setActiveCompanyId(id);
    writeStoredCompanyId(userIdRef.current, id);
  };

  const tr = (key: string) => t(key, locale);

  return (
    <SessionProvider session={session ?? undefined}>
      <AppContext.Provider
        value={{
          locale,
          setLocale: handleSetLocale,
          localeReady,
          appearance,
          setAppearance: handleSetAppearance,
          activeCompanyId,
          setActiveCompanyId: handleSetCompany,
          tr,
        }}
      >
        <UserIdBridge userIdRef={userIdRef} />
        <CompanyPreferenceSync
          activeCompanyId={activeCompanyId}
          setActiveCompanyId={handleSetCompany}
        />
        <ActiveCompanyBootstrap />
        <NotificationToasts />
        {children}
      </AppContext.Provider>
    </SessionProvider>
  );
}

function UserIdBridge({ userIdRef }: { userIdRef: MutableRefObject<string | null> }) {
  const { data: session } = useSession();
  userIdRef.current = (session?.user as { id?: string } | undefined)?.id ?? null;
  return null;
}
