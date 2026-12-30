export type AnvilPrGithubState = 'open' | 'closed' | 'merged' | 'unknown';

export type AnvilPrState = {
  number: number;
  url: string;
  state: AnvilPrGithubState;
  merged: boolean;
  title?: string;
};

export function classifyGithubPull(pr: {
  state?: string | null;
  merged?: boolean | null;
  merged_at?: string | null;
}): AnvilPrGithubState {
  if (pr.merged === true || (typeof pr.merged_at === 'string' && pr.merged_at)) return 'merged';
  if (pr.state === 'open') return 'open';
  if (pr.state === 'closed') return 'closed';
  return 'unknown';
}

export function prStateLabel(state: AnvilPrGithubState, locale: 'es' | 'pt' | 'en' = 'pt'): string {
  const labels: Record<AnvilPrGithubState, Record<'es' | 'pt' | 'en', string>> = {
    open: { es: 'PR abierta', pt: 'PR aberta', en: 'PR open' },
    closed: { es: 'PR cerrada (sin merge)', pt: 'PR fechada (sem merge)', en: 'PR closed (not merged)' },
    merged: { es: 'PR merged', pt: 'PR merged', en: 'PR merged' },
    unknown: { es: 'Estado de la PR desconocido', pt: 'Estado da PR desconhecido', en: 'PR state unknown' },
  };
  return labels[state][locale];
}

/** Merge + Deploy only makes sense while the PR is still open. */
export function canMergeOpenPr(state: AnvilPrGithubState | null | undefined): boolean {
  return !state || state === 'open' || state === 'unknown';
}
