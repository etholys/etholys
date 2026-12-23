'use client';

import { AUTO_REASON_LABELS, type AutoReason } from '@/lib/lab-athena/auto-route';
import { findAssistantModel } from '@/lib/lab-athena/models';
import { useEffect, useState, type ReactNode } from 'react';

type Locale = 'pt' | 'es' | 'en';
type Bucket = { replies: number; costUsd: number; tokens: number; up: number; down: number; redone: number };

type Report = {
  scope: 'me' | 'all';
  canSeeAll: boolean;
  baselineModelId: string;
  days: number;
  totals: Bucket & {
    cacheShare: number;
    autoReplies: number;
    baselineCostUsd: number;
    savedUsd: number;
    webSearches: number;
  };
  byModel: Array<Bucket & { modelId: string }>;
  byReason: Array<Bucket & { reason: string }>;
  byDay: Array<Bucket & { day: string }>;
  byOwner: Array<Bucket & { ownerId: string; name: string }>;
};

const COPY: Record<Locale, Record<string, string>> = {
  pt: {
    title: 'Uso',
    hint: 'Custo estimado das respostas da Athena. Os tokens são os que as APIs devolvem; os preços são estimativas.',
    me: 'Só eu',
    all: 'Todos',
    days: 'dias',
    cost: 'Custo',
    replies: 'Respostas',
    tokens: 'Tokens',
    cache: 'Da cache',
    saved: 'Poupança vs {model}',
    savedHint: 'O mesmo uso com {model} fixo custaria {cost}.',
    auto: '{n}% das respostas em Auto',
    byModel: 'Por modelo',
    byReason: 'Por perfil do Auto',
    byReasonHint: 'Muitos 👎 ou respostas refeitas num perfil indicam que o Auto está a escolher um modelo fraco demais para esse tipo de pedido.',
    ratings: '👍 {up} · 👎 {down} · {redone} refeitas com modelo mais forte',
    byDay: 'Por dia',
    byOwner: 'Por pessoa',
    empty: 'Ainda não há respostas com custo registado neste período.',
    error: 'Não foi possível carregar o uso.',
  },
  es: {
    title: 'Uso',
    hint: 'Costo estimado de las respuestas de Athena. Los tokens son los que devuelven las APIs; los precios son estimaciones.',
    me: 'Solo yo',
    all: 'Todos',
    days: 'días',
    cost: 'Costo',
    replies: 'Respuestas',
    tokens: 'Tokens',
    cache: 'Desde caché',
    saved: 'Ahorro vs {model}',
    savedHint: 'El mismo uso con {model} fijo costaría {cost}.',
    auto: '{n}% de las respuestas en Auto',
    byModel: 'Por modelo',
    byReason: 'Por perfil de Auto',
    byReasonHint: 'Muchos 👎 o respuestas rehechas en un perfil indican que Auto elige un modelo demasiado débil para ese tipo de pedido.',
    ratings: '👍 {up} · 👎 {down} · {redone} rehechas con un modelo más fuerte',
    byDay: 'Por día',
    byOwner: 'Por persona',
    empty: 'Todavía no hay respuestas con costo registrado en este período.',
    error: 'No se pudo cargar el uso.',
  },
  en: {
    title: 'Usage',
    hint: 'Estimated cost of Athena replies. Token counts come from the APIs; prices are estimates.',
    me: 'Just me',
    all: 'Everyone',
    days: 'days',
    cost: 'Cost',
    replies: 'Replies',
    tokens: 'Tokens',
    cache: 'From cache',
    saved: 'Saved vs {model}',
    savedHint: 'The same usage pinned to {model} would cost {cost}.',
    auto: '{n}% of replies in Auto',
    byModel: 'By model',
    byReason: 'By Auto profile',
    byReasonHint: 'Many 👎 or redone replies in a profile mean Auto is picking a model too weak for that kind of request.',
    ratings: '👍 {up} · 👎 {down} · {redone} redone with a stronger model',
    byDay: 'By day',
    byOwner: 'By person',
    empty: 'No replies with recorded cost in this period yet.',
    error: 'Could not load usage.',
  },
};

function usd(value: number): string {
  if (value === 0) return 'US$ 0';
  const abs = Math.abs(value);
  const text = abs < 0.01 ? abs.toFixed(4) : abs < 10 ? abs.toFixed(3) : abs.toFixed(2);
  return `${value < 0 ? '−' : ''}US$ ${text}`;
}

function modelLabel(id: string): string {
  return findAssistantModel(id)?.label ?? id;
}

export function AthenaUsage({ locale }: { locale: Locale }) {
  const t = COPY[locale];
  const [days, setDays] = useState(30);
  const [scope, setScope] = useState<'me' | 'all'>('me');
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let live = true;
    setError(false);
    fetch(`/api/lab/athena/usage?days=${days}&scope=${scope}`)
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((data: Report) => live && setReport(data))
      .catch(() => live && setError(true));
    return () => {
      live = false;
    };
  }, [days, scope]);

  const intlLocale = locale === 'pt' ? 'pt-PT' : locale === 'es' ? 'es-ES' : 'en-US';
  const count = new Intl.NumberFormat(intlLocale, { notation: 'compact', maximumFractionDigits: 1 });
  const baseline = report ? modelLabel(report.baselineModelId) : '';
  const totals = report?.totals;
  const maxDay = Math.max(...(report?.byDay.map((row) => row.costUsd) ?? [0]), 0.000001);

  return (
    <div className="mx-auto w-full max-w-3xl flex-1 overflow-y-auto px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t.title}</h1>
          <p className="mt-1 max-w-lg text-sm text-[#b7b2a8]">{t.hint}</p>
        </div>
        <div className="flex gap-2 text-xs">
          {report?.canSeeAll && (
            <Toggle options={[['me', t.me], ['all', t.all]]} value={scope} onChange={(v) => setScope(v as 'me' | 'all')} />
          )}
          <Toggle
            options={[7, 30, 90].map((d) => [String(d), `${d} ${t.days}`] as [string, string])}
            value={String(days)}
            onChange={(v) => setDays(Number(v))}
          />
        </div>
      </div>

      {error && <p className="mt-6 text-sm text-[#e7b5a2]">{t.error}</p>}
      {!error && !report && <p className="mt-6 text-sm text-[#8d887e]">…</p>}

      {report && totals && (
        <>
          <div className="mt-5 grid grid-cols-2 gap-2 md:grid-cols-4">
            <Card label={t.cost} value={usd(totals.costUsd)} />
            <Card label={t.replies} value={count.format(totals.replies)} />
            <Card label={t.tokens} value={count.format(totals.tokens)} />
            <Card label={t.cache} value={`${Math.round(totals.cacheShare * 100)}%`} />
          </div>

          {totals.replies === 0 ? (
            <p className="mt-6 text-sm text-[#8d887e]">{t.empty}</p>
          ) : (
            <>
              <div className="mt-2 rounded-2xl border border-white/10 bg-[#2a2926] p-4">
                <p className="text-[11px] uppercase tracking-wide text-[#8d887e]">{t.saved.replace('{model}', baseline)}</p>
                <p className={`mt-1 text-2xl font-semibold ${totals.savedUsd >= 0 ? 'text-[#9fd3a8]' : 'text-[#e7b5a2]'}`}>
                  {usd(totals.savedUsd)}
                  {totals.baselineCostUsd > 0 && (
                    <span className="ml-2 text-sm font-normal text-[#b7b2a8]">
                      ({Math.round((totals.savedUsd / totals.baselineCostUsd) * 100)}%)
                    </span>
                  )}
                </p>
                <p className="mt-1 text-xs text-[#b7b2a8]">
                  {t.savedHint.replace('{model}', baseline).replace('{cost}', usd(totals.baselineCostUsd))}{' '}
                  {t.auto.replace('{n}', String(Math.round((totals.autoReplies / totals.replies) * 100)))}
                </p>
                <p className="mt-1 text-xs text-[#b7b2a8]">
                  {t.ratings
                    .replace('{up}', String(totals.up))
                    .replace('{down}', String(totals.down))
                    .replace('{redone}', String(totals.redone))}
                </p>
              </div>

              <Section title={t.byDay}>
                <div className="flex h-28 items-end gap-[2px]">
                  {report.byDay.map((row) => (
                    <div
                      key={row.day}
                      title={`${row.day} · ${usd(row.costUsd)} · ${row.replies} ${t.replies.toLowerCase()}`}
                      className="flex-1 rounded-t bg-[#c96442]/80 hover:bg-[#c96442]"
                      style={{ height: `${Math.max(row.costUsd > 0 ? 4 : 1, (row.costUsd / maxDay) * 100)}%` }}
                    />
                  ))}
                </div>
                <div className="mt-1 flex justify-between text-[10px] text-[#8d887e]">
                  <span>{report.byDay[0]?.day}</span>
                  <span>{report.byDay[report.byDay.length - 1]?.day}</span>
                </div>
              </Section>

              <Section title={t.byModel}>
                <Rows
                  rows={report.byModel.map((row) => ({ key: row.modelId, label: modelLabel(row.modelId), ...row }))}
                  total={totals.costUsd}
                  t={t}
                  count={count}
                />
              </Section>

              {report.byReason.length > 0 && (
                <Section title={t.byReason}>
                  <p className="mb-2 text-xs text-[#8d887e]">{t.byReasonHint}</p>
                  <Rows
                    rows={report.byReason.map((row) => ({
                      key: row.reason,
                      label: AUTO_REASON_LABELS[row.reason as AutoReason]?.[locale] ?? row.reason,
                      ...row,
                    }))}
                    total={totals.costUsd}
                    t={t}
                    count={count}
                  />
                </Section>
              )}

              {report.scope === 'all' && report.byOwner.length > 0 && (
                <Section title={t.byOwner}>
                  <Rows
                    rows={report.byOwner.map((row) => ({ key: row.ownerId, label: row.name, ...row }))}
                    total={totals.costUsd}
                    t={t}
                    count={count}
                  />
                </Section>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function Toggle({
  options,
  value,
  onChange,
}: {
  options: Array<[string, string]>;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex rounded-full bg-white/5 p-0.5">
      {options.map(([id, label]) => (
        <button
          key={id}
          onClick={() => onChange(id)}
          className={`rounded-full px-2.5 py-1 ${id === value ? 'bg-white text-black' : 'text-[#d9d4c8] hover:bg-white/10'}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Card({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-[#2a2926] p-3">
      <p className="text-[11px] uppercase tracking-wide text-[#8d887e]">{label}</p>
      <p className="mt-1 text-lg font-semibold">{value}</p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h2 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-[#8d887e]">{title}</h2>
      {children}
    </section>
  );
}

function Rows({
  rows,
  total,
  t,
  count,
}: {
  rows: Array<Bucket & { key: string; label: string }>;
  total: number;
  t: Record<string, string>;
  count: Intl.NumberFormat;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-white/10">
      {rows.map((row) => {
        const share = total > 0 ? (row.costUsd / total) * 100 : 0;
        return (
          <div key={row.key} className="relative border-b border-white/5 px-3 py-2 text-sm last:border-0">
            <div className="absolute inset-y-0 left-0 bg-white/[0.04]" style={{ width: `${share}%` }} />
            <div className="relative flex items-center gap-3">
              <span className="min-w-0 flex-1 truncate">{row.label}</span>
              <span className="w-24 text-right text-xs text-[#8d887e]" title="👍 / 👎 / refeitas">
                {row.up || row.down || row.redone ? `👍${row.up} 👎${row.down}${row.redone ? ` ↻${row.redone}` : ''}` : ''}
              </span>
              <span className="w-20 text-right text-xs text-[#b7b2a8]">
                {row.replies} {t.replies.toLowerCase()}
              </span>
              <span className="w-16 text-right text-xs text-[#b7b2a8]">{count.format(row.tokens)}</span>
              <span className="w-24 text-right">{usd(row.costUsd)}</span>
              <span className="w-12 text-right text-xs text-[#8d887e]">{Math.round(share)}%</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
