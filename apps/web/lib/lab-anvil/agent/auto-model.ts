/**
 * ANVIL Auto — escolhe modelo barato vs forte por tarefa (estilo Cursor Auto).
 */

export const ANVIL_MODEL_AUTO = 'auto';

export const ANVIL_FIXED_MODELS = [
  { id: 'claude-haiku-4-5', label: 'Haiku', hint: 'rápido / barato' },
  { id: 'claude-sonnet-4-6', label: 'Sonnet', hint: 'código geral' },
  { id: 'claude-opus-4-6', label: 'Opus', hint: 'difícil / caro' },
] as const;

const FAST = 'claude-haiku-4-5';
const STANDARD = 'claude-sonnet-4-6';
const STRONG = 'claude-opus-4-6';

export type AnvilModelTier = 'fast' | 'standard' | 'strong';

export type PickAnvilModelInput = {
  userMessage: string;
  iteration: number;
  /** UI: auto | claude-… */
  modelSelection?: string | null;
  recentToolNames: string[];
  verifyFailedRecently: boolean;
  writeAttemptsWithoutVerifyOk: number;
};

export type PickAnvilModelResult = {
  model: string;
  auto: boolean;
  tier: AnvilModelTier;
  reason: string;
};

const STRONG_PATTERNS =
  /\b(refactor|arquitetur|architect|migrat|prisma\s+schema|security|vulnerab|debug|investig|root\s+cause|performance|otimiz|redesign|monorepo|reestrutur|rewrite)\b/i;

const FAST_PATTERNS =
  /\b(o\s+que\s+é|como\s+funciona|explain|what\s+is|where\s+is|list|mostra|show|resumo|summary|explica)\b/i;

const WRITE_INTENT =
  /\b(implement|corrige|fix|adiciona|add|cria|create|edit|atualiza|update|remove|deploy|publica|publish|escreve|write)\b/i;

const READ_ONLY_TOOLS = new Set([
  'grep_search',
  'grep',
  'glob',
  'read_file',
  'list_dir',
  'get_workspace_status',
  'git_diff',
]);
const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'delete_file']);

/** Voltas longas: >= STANDARD_AFTER pelo menos Sonnet; >= STRONG_AFTER Opus. */
const STANDARD_AFTER_ITER = 8;
const STRONG_AFTER_ITER = 22;

function tierToModel(tier: AnvilModelTier): string {
  if (tier === 'fast') return FAST;
  if (tier === 'strong') return STRONG;
  return STANDARD;
}

function bumpTier(tier: AnvilModelTier): AnvilModelTier {
  if (tier === 'fast') return 'standard';
  if (tier === 'standard') return 'strong';
  return 'strong';
}

export function classifyAnvilTaskTier(opts: PickAnvilModelInput): { tier: AnvilModelTier; reason: string } {
  const msg = opts.userMessage.trim();
  const len = msg.length;
  const tools = opts.recentToolNames;

  if (STRONG_PATTERNS.test(msg) || len > 900) {
    return { tier: 'strong', reason: 'tarefa complexa (texto longo ou palavras-chave fortes)' };
  }

  const readOnlyTools = tools.length > 0 && tools.every((t) => READ_ONLY_TOOLS.has(t));

  if (
    (len < 140 && (FAST_PATTERNS.test(msg) || msg.endsWith('?')) && !WRITE_INTENT.test(msg)) ||
    (opts.iteration > 0 && readOnlyTools && len < 200 && !WRITE_INTENT.test(msg))
  ) {
    return { tier: 'fast', reason: 'exploração / pergunta curta sem intenção de escrita' };
  }

  if (WRITE_INTENT.test(msg) || tools.some((t) => WRITE_TOOLS.has(t))) {
    return { tier: 'standard', reason: 'implementação ou escrita de ficheiros' };
  }

  return { tier: 'standard', reason: 'tarefa geral de engenharia' };
}

export function pickAnvilModelForTurn(opts: PickAnvilModelInput): PickAnvilModelResult {
  const sel = (opts.modelSelection || ANVIL_MODEL_AUTO).trim();
  const fixed = ANVIL_FIXED_MODELS.find((m) => m.id === sel);
  if (fixed) {
    const tier =
      fixed.id === FAST ? 'fast' : fixed.id === STRONG ? 'strong' : ('standard' as AnvilModelTier);
    return { model: fixed.id, auto: false, tier, reason: `modelo fixo (${fixed.label})` };
  }

  let { tier, reason } = classifyAnvilTaskTier(opts);

  if (opts.verifyFailedRecently) {
    const prev = tier;
    tier = bumpTier(tier);
    reason = `${reason}; verify falhou → ${prev}→${tier}`;
  }
  if (opts.writeAttemptsWithoutVerifyOk >= 2) {
    const prev = tier;
    tier = bumpTier(tier);
    reason = `${reason}; várias escritas sem verify OK → ${prev}→${tier}`;
  }
  if (opts.iteration >= STRONG_AFTER_ITER) {
    tier = 'strong';
    reason = `${reason}; muitas voltas do agente (iter ${opts.iteration})`;
  } else if (opts.iteration >= STANDARD_AFTER_ITER && tier === 'fast') {
    tier = 'standard';
    reason = `${reason}; voltas longas (iter ${opts.iteration}) → standard`;
  }

  return { model: tierToModel(tier), auto: true, tier, reason };
}