'use client';

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { signOut, useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { Check, ChevronDown, Loader2, LogOut, Plus, Trash2, Users } from 'lucide-react';
import { cn, getInitials } from '@/lib/utils';

type PublicAccount = {
  userId: string;
  email: string;
  name: string | null;
  image: string | null;
  active: boolean;
};

type Props = {
  locale?: string;
  tone?: 'light' | 'dark';
  /** Compact trigger (avatar only) — Hub header. */
  compact?: boolean;
  /** Open menu above the trigger (sidebars). */
  dropUp?: boolean;
  className?: string;
  avatarClassName?: string;
};

function t(locale: string, es: string, pt: string, en: string) {
  if (locale === 'pt') return pt;
  if (locale === 'en') return en;
  return es;
}

export function AccountSwitcher({
  locale = 'es',
  tone = 'dark',
  compact = false,
  dropUp = false,
  className,
  avatarClassName,
}: Props) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<PublicAccount[]>([]);
  const [max, setMax] = useState(5);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  const dark = tone === 'dark';

  const activeName = session?.user?.name || accounts.find((a) => a.active)?.name || '';
  const activeEmail = session?.user?.email || accounts.find((a) => a.active)?.email || '';
  const activeImage =
    session?.user?.image || accounts.find((a) => a.active)?.image || null;

  const load = useCallback(async () => {
    if (status !== 'authenticated') return;
    try {
      const r = await fetch('/api/auth/accounts', { cache: 'no-store', credentials: 'include' });
      if (!r.ok) return;
      const d = (await r.json()) as { accounts?: PublicAccount[]; max?: number };
      setAccounts(Array.isArray(d.accounts) ? d.accounts : []);
      if (typeof d.max === 'number') setMax(d.max);
    } catch {
      /* ignore */
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!open) return;
    void load();
    const onDoc = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('touchstart', onDoc);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('touchstart', onDoc);
    };
  }, [open, load]);

  const switchTo = async (userId: string) => {
    if (busyId || accounts.find((a) => a.userId === userId)?.active) {
      setOpen(false);
      return;
    }
    setBusyId(userId);
    setError(null);
    try {
      const r = await fetch('/api/auth/accounts/switch', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) {
        setError(
          d.error === 'account_session_expired'
            ? t(locale, 'Sesión expirada. Vuelve a iniciar sesión.', 'Sessão expirada. Volte a entrar.', 'Session expired. Sign in again.')
            : t(locale, 'No se pudo cambiar de cuenta.', 'Não foi possível mudar de conta.', 'Could not switch account.'),
        );
        await load();
        return;
      }
      setOpen(false);
      window.location.assign('/hub');
    } catch {
      setError(t(locale, 'Error de red.', 'Erro de rede.', 'Network error.'));
    } finally {
      setBusyId(null);
    }
  };

  const addAccount = async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch('/api/auth/accounts', {
        method: 'POST',
        credentials: 'include',
      });
      const d = (await r.json().catch(() => ({}))) as { error?: string; max?: number };
      if (r.status === 409 || d.error === 'jar_full') {
        setError(
          t(
            locale,
            `Máximo ${d.max ?? max} cuentas conectadas.`,
            `Máximo ${d.max ?? max} contas ligadas.`,
            `Maximum ${d.max ?? max} connected accounts.`,
          ),
        );
        return;
      }
      if (!r.ok) {
        setError(t(locale, 'No se pudo preparar la cuenta.', 'Não foi possível preparar a conta.', 'Could not prepare account.'));
        return;
      }
      setOpen(false);
      await signOut({ callbackUrl: '/login?addAccount=1' });
    } catch {
      setError(t(locale, 'Error de red.', 'Erro de rede.', 'Network error.'));
    } finally {
      setLoading(false);
    }
  };

  const removeAccount = async (userId: string, e: ReactMouseEvent) => {
    e.stopPropagation();
    if (busyId) return;
    setBusyId(userId);
    setError(null);
    try {
      const r = await fetch('/api/auth/accounts', {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
      const d = (await r.json().catch(() => ({}))) as { signedOut?: boolean; switchedTo?: string };
      if (!r.ok) {
        setError(t(locale, 'No se pudo quitar la cuenta.', 'Não foi possível remover a conta.', 'Could not remove account.'));
        return;
      }
      if (d.signedOut) {
        setOpen(false);
        router.replace('/login');
        return;
      }
      if (d.switchedTo) {
        setOpen(false);
        window.location.assign('/hub');
        return;
      }
      await load();
    } catch {
      setError(t(locale, 'Error de red.', 'Erro de rede.', 'Network error.'));
    } finally {
      setBusyId(null);
    }
  };

  const signOutAll = async () => {
    setLoading(true);
    try {
      await fetch('/api/auth/accounts', {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ all: true }),
      });
      await signOut({ callbackUrl: '/login' });
    } finally {
      setLoading(false);
    }
  };

  const signOutCurrent = async () => {
    setLoading(true);
    try {
      const active = accounts.find((a) => a.active);
      if (active && accounts.length > 1) {
        const r = await fetch('/api/auth/accounts', {
          method: 'DELETE',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: active.userId }),
        });
        const d = (await r.json().catch(() => ({}))) as { signedOut?: boolean; switchedTo?: string };
        if (d.switchedTo) {
          window.location.assign('/hub');
          return;
        }
        if (d.signedOut) {
          router.replace('/login');
          return;
        }
      }
      await signOut({ callbackUrl: '/login' });
    } finally {
      setLoading(false);
    }
  };

  if (status !== 'authenticated') return null;

  return (
    <div ref={ref} className={cn('relative', className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'flex items-center gap-2 rounded-lg transition',
          dark
            ? 'text-white/80 hover:bg-white/5 hover:text-white'
            : 'text-slate-700 hover:bg-slate-100',
          compact ? 'p-0.5' : 'w-full px-2 py-1.5',
        )}
        aria-expanded={open}
        aria-haspopup="menu"
        title={t(locale, 'Cuentas', 'Contas', 'Accounts')}
      >
        {activeImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={activeImage}
            alt=""
            className={cn('h-7 w-7 rounded-full object-cover', avatarClassName)}
          />
        ) : (
          <div
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold',
              avatarClassName || (dark ? 'bg-teal-500/20 text-teal-200' : 'bg-teal-100 text-teal-800'),
            )}
          >
            {getInitials(activeName || activeEmail)}
          </div>
        )}
        {!compact && (
          <>
            <div className="min-w-0 text-left">
              <p className={cn('truncate text-sm font-medium', dark ? 'text-white' : 'text-slate-900')}>
                {activeName || '—'}
              </p>
              <p className={cn('truncate text-xs', dark ? 'text-white/40' : 'text-slate-500')}>
                {activeEmail}
              </p>
            </div>
            <ChevronDown className={cn('h-3.5 w-3.5 shrink-0', dark ? 'text-white/40' : 'text-slate-400')} />
          </>
        )}
      </button>

      {open && (
        <div
          role="menu"
          className={cn(
            'absolute right-0 z-50 w-72 overflow-hidden rounded-xl border shadow-xl',
            dropUp ? 'bottom-full mb-2' : 'top-full mt-2',
            dark
              ? 'border-white/10 bg-[#0c1620] text-white'
              : 'border-slate-200 bg-white text-slate-900',
          )}
        >
          <div className={cn('border-b px-3 py-2.5', dark ? 'border-white/10' : 'border-slate-100')}>
            <p className={cn('flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider', dark ? 'text-white/45' : 'text-slate-500')}>
              <Users className="h-3 w-3" />
              {t(locale, 'Cuentas conectadas', 'Contas ligadas', 'Connected accounts')}
            </p>
          </div>

          <ul className="max-h-64 overflow-y-auto py-1">
            {(accounts.length ? accounts : [{ userId: 'self', email: activeEmail, name: activeName, image: activeImage, active: true }]).map(
              (a) => (
                <li key={a.userId}>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={Boolean(busyId)}
                    onClick={() => void switchTo(a.userId)}
                    className={cn(
                      'flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm transition',
                      dark ? 'hover:bg-white/5' : 'hover:bg-slate-50',
                      a.active && (dark ? 'bg-teal-500/10' : 'bg-teal-50'),
                    )}
                  >
                    {a.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={a.image} alt="" className="h-8 w-8 rounded-full object-cover" />
                    ) : (
                      <div
                        className={cn(
                          'flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold',
                          dark ? 'bg-white/10 text-white/80' : 'bg-slate-100 text-slate-700',
                        )}
                      >
                        {getInitials(a.name || a.email)}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{a.name || a.email}</p>
                      {a.name ? (
                        <p className={cn('truncate text-xs', dark ? 'text-white/40' : 'text-slate-500')}>
                          {a.email}
                        </p>
                      ) : null}
                    </div>
                    {busyId === a.userId ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin opacity-60" />
                    ) : a.active ? (
                      <Check className="h-4 w-4 shrink-0 text-teal-400" />
                    ) : accounts.length > 1 ? (
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => void removeAccount(a.userId, e)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            void removeAccount(a.userId, e as unknown as ReactMouseEvent);
                          }
                        }}
                        className={cn(
                          'rounded p-1 opacity-50 transition hover:opacity-100',
                          dark ? 'hover:bg-white/10 hover:text-red-300' : 'hover:bg-slate-200 hover:text-red-600',
                        )}
                        title={t(locale, 'Quitar', 'Remover', 'Remove')}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </span>
                    ) : null}
                  </button>
                </li>
              ),
            )}
          </ul>

          {error ? (
            <p className={cn('px-3 py-1.5 text-xs', dark ? 'text-red-300' : 'text-red-600')}>{error}</p>
          ) : null}

          <div className={cn('space-y-0.5 border-t p-1.5', dark ? 'border-white/10' : 'border-slate-100')}>
            <button
              type="button"
              disabled={loading || accounts.length >= max}
              onClick={() => void addAccount()}
              className={cn(
                'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm transition disabled:opacity-40',
                dark ? 'text-teal-300 hover:bg-white/5' : 'text-teal-700 hover:bg-teal-50',
              )}
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {t(locale, 'Añadir otra cuenta', 'Adicionar outra conta', 'Add another account')}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void signOutCurrent()}
              className={cn(
                'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm transition',
                dark ? 'text-white/60 hover:bg-white/5 hover:text-red-300' : 'text-slate-600 hover:bg-slate-50 hover:text-red-600',
              )}
            >
              <LogOut className="h-4 w-4" />
              {t(locale, 'Salir de esta cuenta', 'Sair desta conta', 'Sign out of this account')}
            </button>
            {accounts.length > 1 ? (
              <button
                type="button"
                disabled={loading}
                onClick={() => void signOutAll()}
                className={cn(
                  'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm transition',
                  dark ? 'text-white/40 hover:bg-white/5 hover:text-red-300' : 'text-slate-500 hover:bg-slate-50 hover:text-red-600',
                )}
              >
                <LogOut className="h-4 w-4" />
                {t(locale, 'Salir de todas', 'Sair de todas', 'Sign out of all')}
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
