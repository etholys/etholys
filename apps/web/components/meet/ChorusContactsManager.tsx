'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Check,
  Loader2,
  Pencil,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useApp } from '@/app/providers';
import { useEnsureActiveCompany } from '@/hooks/useEnsureActiveCompany';
import { AppearanceToggle } from '@/components/hub/AppearanceToggle';
import { SystemAtmosphere } from '@/components/hub/SystemAtmosphere';
import { CompanyPicker } from '@/components/hub/CompanyPicker';
import { CompanyRequiredPanel } from '@/components/hub/CompanyRequiredPanel';
import { sysTheme } from '@/lib/system-shell';
import { cn } from '@/lib/utils';
import { fetchMeetJson } from '@/lib/meet/fetch-json';

type ContactRow = {
  id: string | null;
  email: string;
  name: string;
  source: 'saved' | 'team' | 'recent';
};

export default function ChorusContactsManager() {
  const { locale } = useApp();
  const t = (pt: string, es: string, en: string) => (locale === 'pt' ? pt : locale === 'es' ? es : en);
  const {
    companies,
    companiesReady,
    companiesLoadError,
    companiesHttpStatus,
    companyId,
    setActiveCompanyId,
    reloadCompanies,
  } = useEnsureActiveCompany();

  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    setError(null);
    try {
      const { res, data } = await fetchMeetJson<{ contacts?: ContactRow[]; error?: string }>(
        `/api/meet/contacts?companyId=${encodeURIComponent(companyId)}&savedOnly=1`,
      );
      if (!res.ok) throw new Error(data.error || 'error');
      const rows = Array.isArray(data.contacts) ? data.contacts : [];
      setContacts(rows.filter((row) => row.source === 'saved' && row.id));
    } catch (err) {
      setContacts([]);
      setError(err instanceof Error ? err.message : t('Erro ao carregar.', 'Error al cargar.', 'Failed to load.'));
    } finally {
      setLoading(false);
    }
  }, [companyId, locale]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (row) => row.name.toLowerCase().includes(q) || row.email.toLowerCase().includes(q),
    );
  }, [contacts, query]);

  function startEdit(row: ContactRow) {
    if (!row.id) return;
    setEditingId(row.id);
    setDraftName(row.name);
    setInfo(null);
    setError(null);
  }

  function cancelEdit() {
    setEditingId(null);
    setDraftName('');
  }

  async function saveEdit(row: ContactRow) {
    if (!companyId || !row.id) return;
    const name = draftName.trim();
    if (!name) {
      setError(t('O nome não pode ficar vazio.', 'El nombre no puede quedar vacío.', 'Name cannot be empty.'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { res, data } = await fetchMeetJson<{ contact?: ContactRow; error?: string }>(
        '/api/meet/contacts',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ companyId, email: row.email, name }),
        },
      );
      if (!res.ok || !data.contact) throw new Error(data.error || 'error');
      setContacts((prev) =>
        prev.map((item) =>
          item.id === row.id ? { ...item, name: data.contact!.name, email: data.contact!.email } : item,
        ),
      );
      setInfo(t('Nome atualizado.', 'Nombre actualizado.', 'Name updated.'));
      cancelEdit();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Erro ao guardar.', 'Error al guardar.', 'Failed to save.'));
    } finally {
      setSaving(false);
    }
  }

  async function removeContact(row: ContactRow) {
    if (!companyId || !row.id) return;
    const ok = window.confirm(
      t(
        `Remover o contacto «${row.name}»? O e-mail deixa de aparecer nas sugestões guardadas.`,
        `¿Quitar el contacto «${row.name}»? El email deja de aparecer en las sugerencias guardadas.`,
        `Remove contact “${row.name}”? The email will no longer appear in saved suggestions.`,
      ),
    );
    if (!ok) return;
    setDeletingId(row.id);
    setError(null);
    try {
      const { res, data } = await fetchMeetJson<{ ok?: boolean; error?: string }>(
        `/api/meet/contacts?companyId=${encodeURIComponent(companyId)}&id=${encodeURIComponent(row.id)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) throw new Error(data.error || 'error');
      setContacts((prev) => prev.filter((item) => item.id !== row.id));
      if (editingId === row.id) cancelEdit();
      setInfo(t('Contacto removido.', 'Contacto eliminado.', 'Contact removed.'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Erro ao remover.', 'Error al eliminar.', 'Failed to remove.'));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className={cn('etholys-system etholys-meet relative isolate min-h-dvh w-full', sysTheme.canvas)}>
      <SystemAtmosphere accent="teal" />
      <div className="relative z-10 mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-6 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              href={companyId ? `/hub/meet?companyId=${encodeURIComponent(companyId)}` : '/hub/meet'}
              className="inline-flex items-center gap-2 rounded-full border border-[color:var(--sys-line)] bg-[color:var(--sys-panel)] px-3 py-1.5 text-sm text-[color:var(--sys-ink)] hover:bg-[color:var(--sys-panel-soft)]"
            >
              <ArrowLeft className="h-4 w-4" />
              CHORUS
            </Link>
            <div>
              <p className={sysTheme.brand}>CHORUS</p>
              <h1 className="text-lg font-semibold text-[color:var(--sys-ink)]">
                {t('Contactos', 'Contactos', 'Contacts')}
              </h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <CompanyPicker
              companies={companies}
              activeCompanyId={companyId}
              onSelect={setActiveCompanyId}
              ready={companiesReady}
              error={companiesLoadError}
              onRetry={() => void reloadCompanies()}
              locale={locale}
              className="hub-company-picker-dark"
            />
            <AppearanceToggle collapsed />
          </div>
        </header>

        {!companyId ? (
          <CompanyRequiredPanel
            locale={locale}
            companies={companies}
            ready={companiesReady}
            error={companiesLoadError}
            httpStatus={companiesHttpStatus}
            activeCompanyId={companyId}
            onSelect={setActiveCompanyId}
            onRetry={() => void reloadCompanies()}
          />
        ) : (
          <section className="rounded-2xl border border-[color:var(--sys-line)] bg-[color:var(--sys-panel)] p-4 shadow-sm sm:p-5">
            <div className="flex items-start gap-2">
              <Users className="mt-0.5 h-5 w-5 text-teal-600" />
              <div>
                <h2 className="font-semibold text-[color:var(--sys-ink)]">
                  {t('Nomes nos convites', 'Nombres en las invitaciones', 'Names on invites')}
                </h2>
                <p className="mt-0.5 text-sm text-[color:var(--sys-muted)]">
                  {t(
                    'Edita o nome que aparece nas etiquetas de Convidados. O e-mail mantém-se.',
                    'Edita el nombre que aparece en las etiquetas de Invitados. El email se mantiene.',
                    'Edit the name shown on Guests tags. The email stays the same.',
                  )}
                </p>
              </div>
            </div>

            <div className="relative mt-4">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[color:var(--sys-faint)]" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('Procurar por nome ou e-mail…', 'Buscar por nombre o email…', 'Search by name or email…')}
                className="w-full rounded-xl border border-[color:var(--sys-line)] bg-[color:var(--sys-panel-soft)] py-2.5 pl-9 pr-3 text-sm text-[color:var(--sys-ink)] outline-none focus:ring-2 focus:ring-teal-500/40"
              />
            </div>

            {error && (
              <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">
                {error}
              </p>
            )}
            {info && (
              <p className="mt-3 inline-flex items-center gap-1.5 text-sm text-emerald-700">
                <Check className="h-4 w-4" />
                {info}
              </p>
            )}

            <div className="mt-4 min-h-[12rem]">
              {loading ? (
                <div className="flex items-center justify-center gap-2 py-12 text-sm text-[color:var(--sys-muted)]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('A carregar…', 'Cargando…', 'Loading…')}
                </div>
              ) : filtered.length === 0 ? (
                <p className="py-10 text-center text-sm text-[color:var(--sys-muted)]">
                  {contacts.length === 0
                    ? t(
                        'Ainda não tens contactos guardados. Ao adicionar convidados numa reunião, podes guardar o nome.',
                        'Aún no tienes contactos guardados. Al añadir invitados en una reunión, puedes guardar el nombre.',
                        'No saved contacts yet. When you add guests to a meeting, you can save the name.',
                      )
                    : t('Nenhum contacto corresponde à procura.', 'Ningún contacto coincide con la búsqueda.', 'No contacts match your search.')}
                </p>
              ) : (
                <ul className="divide-y divide-[color:var(--sys-line)]">
                  {filtered.map((row) => {
                    const isEditing = editingId === row.id;
                    return (
                      <li key={row.id || row.email} className="flex flex-wrap items-center gap-3 py-3">
                        <div className="min-w-0 flex-1">
                          {isEditing ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                autoFocus
                                value={draftName}
                                onChange={(event) => setDraftName(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter') {
                                    event.preventDefault();
                                    void saveEdit(row);
                                  } else if (event.key === 'Escape') {
                                    event.preventDefault();
                                    cancelEdit();
                                  }
                                }}
                                className="min-w-[10rem] flex-1 rounded-lg border border-teal-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 outline-none focus:ring-2 focus:ring-teal-500"
                                aria-label={t('Nome do contacto', 'Nombre del contacto', 'Contact name')}
                              />
                              <button
                                type="button"
                                disabled={saving || !draftName.trim()}
                                onClick={() => void saveEdit(row)}
                                className="rounded-full bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                              >
                                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t('Guardar', 'Guardar', 'Save')}
                              </button>
                              <button
                                type="button"
                                onClick={cancelEdit}
                                className="rounded-full p-1.5 text-slate-500 hover:bg-slate-100"
                                aria-label={t('Cancelar', 'Cancelar', 'Cancel')}
                              >
                                <X className="h-4 w-4" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => startEdit(row)}
                              className="group w-full text-left"
                            >
                              <span className="block truncate text-sm font-medium text-[color:var(--sys-ink)] group-hover:text-teal-800">
                                {row.name}
                              </span>
                              <span className="block truncate text-xs text-[color:var(--sys-muted)]">{row.email}</span>
                            </button>
                          )}
                        </div>
                        {!isEditing && (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => startEdit(row)}
                              className="inline-flex items-center gap-1 rounded-full border border-[color:var(--sys-line)] px-2.5 py-1.5 text-xs font-medium text-[color:var(--sys-ink)] hover:bg-[color:var(--sys-panel-soft)]"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              {t('Editar nome', 'Editar nombre', 'Edit name')}
                            </button>
                            <button
                              type="button"
                              disabled={deletingId === row.id}
                              onClick={() => void removeContact(row)}
                              className="rounded-full p-1.5 text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                              aria-label={t('Remover contacto', 'Quitar contacto', 'Remove contact')}
                            >
                              {deletingId === row.id ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Trash2 className="h-4 w-4" />
                              )}
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
