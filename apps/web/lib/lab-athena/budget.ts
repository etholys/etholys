/**
 * Limite de gasto mensal da Athena.
 * Sem limite definido, ninguém é travado. Perto do teto, o Auto deixa de usar Opus e Fable;
 * no teto, o pedido é recusado até ao mês seguinte (ou até um system admin subir o limite).
 */

import { clampEffort, type AssistantModel, type EffortId } from '@/lib/lab-athena/models';

export const BUDGET_WARN_RATIO = 0.8;
/** Teto aceite no formulário do admin, em dólares por mês. */
export const BUDGET_MAX_USD = 10_000;

/** Modelos que o Auto deixa de escolher a partir de 80% do limite. */
export const BUDGET_CAPPED_MODELS = new Set([
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-opus-5-5',
  'claude-opus-4-6',
]);

export type BudgetStatus = 'open' | 'near' | 'over';

export type BudgetSnapshot = {
  month: string;
  spentUsd: number;
  limitUsd: number | null;
  remainingUsd: number | null;
  ratio: number | null;
  status: BudgetStatus;
  unlimited: boolean;
};

export type BudgetPick = { model: AssistantModel; effort: EffortId };

/** Primeiro instante do mês civil em UTC. */
export function monthStartUtc(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function monthKeyUtc(now = new Date()): string {
  return monthStartUtc(now).toISOString().slice(0, 7);
}

/**
 * `override` undefined = segue o geral.
 * `unlimited` ignora o geral e o próprio número.
 * `null` no limite efetivo = sem teto.
 */
export function resolveMonthlyLimit(opts: {
  defaultMonthlyUsd: number | null;
  overrideMonthlyUsd?: number | null;
  unlimited?: boolean;
}): number | null {
  if (opts.unlimited) return null;
  if (opts.overrideMonthlyUsd != null) return opts.overrideMonthlyUsd;
  return opts.defaultMonthlyUsd;
}

export function budgetState(spentUsd: number, limitUsd: number | null, now = new Date()): BudgetSnapshot {
  const spent = Math.max(0, spentUsd);
  if (limitUsd == null || limitUsd < 0) {
    return {
      month: monthKeyUtc(now),
      spentUsd: roundUsd(spent),
      limitUsd: null,
      remainingUsd: null,
      ratio: null,
      status: 'open',
      unlimited: true,
    };
  }
  const ratio = limitUsd === 0 ? 1 : spent / limitUsd;
  const status: BudgetStatus = spent >= limitUsd ? 'over' : ratio >= BUDGET_WARN_RATIO ? 'near' : 'open';
  return {
    month: monthKeyUtc(now),
    spentUsd: roundUsd(spent),
    limitUsd,
    remainingUsd: roundUsd(Math.max(0, limitUsd - spent)),
    ratio,
    status,
    unlimited: false,
  };
}

export function isBudgetCappedModel(modelId: string): boolean {
  return BUDGET_CAPPED_MODELS.has(modelId);
}

/**
 * Perto do limite: tira Opus/Fable e desce esforço Extra/Máximo para Alto.
 * Se a lista ficar vazia, devolve os substitutos (perfil geral).
 */
export function capPicksForBudget(picks: BudgetPick[], substitutes: BudgetPick[]): BudgetPick[] {
  const capped = picks
    .filter((pick) => !isBudgetCappedModel(pick.model.id))
    .map((pick) => ({
      model: pick.model,
      effort: pick.effort === 'xhigh' || pick.effort === 'max' ? clampEffort(pick.model, 'high') : pick.effort,
    }));
  const source = capped.length ? capped : substitutes;
  const seen = new Set<string>();
  return source.filter((pick) => (seen.has(pick.model.id) ? false : (seen.add(pick.model.id), true)));
}

export function parseBudgetUsd(value: unknown): number | null | undefined {
  if (value === null || value === '') return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value < 0 || value > BUDGET_MAX_USD) return undefined;
  return Math.round(value * 100) / 100;
}

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function budgetBlockedMessage(snapshot: BudgetSnapshot): string {
  const limit = snapshot.limitUsd ?? 0;
  return `Limite deste mês atingido (US$ ${formatUsd(snapshot.spentUsd)} de US$ ${formatUsd(limit)}). A Athena volta no dia 1, ou quando o limite for aumentado.`;
}

export function budgetPinnedMessage(modelLabel: string): string {
  return `Estás perto do limite deste mês. ${modelLabel} fica de fora até ao dia 1. Escolhe Auto ou um modelo mais barato.`;
}

export function budgetRetryMessage(): string {
  return 'Estás perto do limite deste mês. O modelo mais forte fica de fora até ao dia 1.';
}

function formatUsd(value: number): string {
  return value.toFixed(2);
}
