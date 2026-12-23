/**
 * Relatório de uso da Athena a partir das respostas guardadas (LabAthenaMessage com costUsd).
 * A poupança compara o custo real com o mesmo perfil de tokens no Sonnet 5.5, que era o
 * predefinido antes do modo Auto.
 */

import { estimateLlmCostUsd } from '@/lib/llm-usage';

export const USAGE_BASELINE_MODEL = 'claude-sonnet-5-5';

export type UsageRow = {
  createdAt: Date;
  modelId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  webSearches: number | null;
  costUsd: number | null;
  ownerId: string;
  /** Perfil do Auto; 'retry' = refeita a pedido; null = modelo fixado. */
  autoReason: string | null;
  rating: number | null;
  /** Foi refeita com um modelo mais forte (conta no custo, não no ecrã). */
  replaced: boolean;
};

/** up/down = 👍/👎; redone = respostas que a pessoa mandou refazer com modelo mais forte. */
type Bucket = { replies: number; costUsd: number; tokens: number; up: number; down: number; redone: number };

export type UsageReport = {
  days: number;
  totals: Bucket & {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    webSearches: number;
    /** Parte da entrada que veio da cache (0–1). */
    cacheShare: number;
    autoReplies: number;
    baselineCostUsd: number;
    savedUsd: number;
  };
  byModel: Array<Bucket & { modelId: string }>;
  /** Só respostas do Auto (e refeitas), por perfil — mostra que perfis erram mais. */
  byReason: Array<Bucket & { reason: string }>;
  byDay: Array<Bucket & { day: string }>;
  byOwner: Array<Bucket & { ownerId: string }>;
};

const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

function add(bucket: Bucket, cost: number, tokens: number, row: UsageRow) {
  bucket.replies += 1;
  bucket.costUsd = round(bucket.costUsd + cost);
  bucket.tokens += tokens;
  if (row.rating === 1) bucket.up += 1;
  if (row.rating === -1) bucket.down += 1;
  if (row.replaced) bucket.redone += 1;
}

function empty(): Bucket {
  return { replies: 0, costUsd: 0, tokens: 0, up: 0, down: 0, redone: 0 };
}

export function buildUsageReport(rows: UsageRow[], days: number, now = new Date()): UsageReport {
  const totals = {
    ...empty(),
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    webSearches: 0,
    cacheShare: 0,
    autoReplies: 0,
    baselineCostUsd: 0,
    savedUsd: 0,
  };
  const models = new Map<string, Bucket>();
  const owners = new Map<string, Bucket>();
  const reasons = new Map<string, Bucket>();
  const dayMap = new Map<string, Bucket>();

  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    dayMap.set(day, empty());
  }

  for (const row of rows) {
    if (row.costUsd == null) continue;
    const input = row.inputTokens ?? 0;
    const output = row.outputTokens ?? 0;
    const cacheRead = row.cacheReadTokens ?? 0;
    const cacheWrite = row.cacheWriteTokens ?? 0;
    const web = row.webSearches ?? 0;
    const tokens = input + output + cacheRead + cacheWrite;
    const cost = row.costUsd;

    add(totals, cost, tokens, row);
    totals.inputTokens += input;
    totals.outputTokens += output;
    totals.cacheReadTokens += cacheRead;
    totals.cacheWriteTokens += cacheWrite;
    totals.webSearches += web;
    if (row.autoReason && row.autoReason !== 'retry') totals.autoReplies += 1;
    totals.baselineCostUsd = round(
      totals.baselineCostUsd +
        estimateLlmCostUsd({
          model: USAGE_BASELINE_MODEL,
          inputTokens: input,
          outputTokens: output,
          cacheReadTokens: cacheRead,
          cacheCreationTokens: cacheWrite,
          webSearchRequests: web,
        }),
    );

    const modelId = row.modelId || 'desconhecido';
    if (!models.has(modelId)) models.set(modelId, empty());
    add(models.get(modelId)!, cost, tokens, row);

    if (!owners.has(row.ownerId)) owners.set(row.ownerId, empty());
    add(owners.get(row.ownerId)!, cost, tokens, row);

    if (row.autoReason) {
      if (!reasons.has(row.autoReason)) reasons.set(row.autoReason, empty());
      add(reasons.get(row.autoReason)!, cost, tokens, row);
    }

    const day = row.createdAt.toISOString().slice(0, 10);
    const bucket = dayMap.get(day);
    if (bucket) add(bucket, cost, tokens, row);
  }

  const inputAll = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens;
  totals.cacheShare = inputAll ? totals.cacheReadTokens / inputAll : 0;
  totals.savedUsd = round(totals.baselineCostUsd - totals.costUsd);

  const byCost = <T extends Bucket>(a: T, b: T) => b.costUsd - a.costUsd || b.replies - a.replies;
  return {
    days,
    totals,
    byModel: Array.from(models, ([modelId, bucket]) => ({ modelId, ...bucket })).sort(byCost),
    byReason: Array.from(reasons, ([reason, bucket]) => ({ reason, ...bucket })).sort(byCost),
    byDay: Array.from(dayMap, ([day, bucket]) => ({ day, ...bucket })),
    byOwner: Array.from(owners, ([ownerId, bucket]) => ({ ownerId, ...bucket })).sort(byCost),
  };
}
