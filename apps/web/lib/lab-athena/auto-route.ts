/**
 * Modo Auto da Athena: escolhe modelo e esforço por mensagem, sem chamada extra a um LLM.
 * Regra: o modelo mais barato que aguenta a tarefa. Claude e Gemini entram no mesmo catálogo;
 * cada perfil tem uma lista ordenada e fica o primeiro com chave na conta.
 */

import { clampEffort, findAssistantModel, type AssistantModel, type EffortId } from '@/lib/lab-athena/models';

export type AutoReason =
  | 'quick'
  | 'current'
  | 'standard'
  | 'writing'
  | 'code'
  | 'reasoning'
  | 'longInput'
  | 'heavy'
  | 'followUp'
  /** A pessoa pediu para refazer com um modelo mais forte depois de um 👎. */
  | 'retry';

type Profile = Exclude<AutoReason, 'followUp' | 'retry'>;

export type AutoPick = { model: AssistantModel; effort: EffortId };

export type AutoRoute = AutoPick & {
  reason: AutoReason;
  /** Alternativas pela mesma ordem, para tentar a seguinte quando o modelo falha antes de responder. */
  fallbacks: AutoPick[];
};

export const AUTO_REASON_LABELS: Record<AutoReason, { pt: string; es: string; en: string }> = {
  quick: { pt: 'Pedido curto', es: 'Pedido corto', en: 'Short request' },
  current: { pt: 'Informação atual', es: 'Información actual', en: 'Current information' },
  standard: { pt: 'Geral', es: 'General', en: 'General' },
  writing: { pt: 'Redação', es: 'Redacción', en: 'Writing' },
  code: { pt: 'Código', es: 'Código', en: 'Code' },
  reasoning: { pt: 'Análise', es: 'Análisis', en: 'Analysis' },
  longInput: { pt: 'Texto longo', es: 'Texto largo', en: 'Long input' },
  heavy: { pt: 'Raciocínio pesado', es: 'Razonamiento pesado', en: 'Heavy reasoning' },
  followUp: { pt: 'Continuação', es: 'Continuación', en: 'Follow-up' },
  retry: { pt: 'Modelo mais forte', es: 'Modelo más fuerte', en: 'Stronger model' },
};

type Candidate = [modelId: string, effort: EffortId];

const PROFILES: Record<Profile, Candidate[]> = {
  quick: [
    ['claude-haiku-5-5', 'low'],
    ['gemini-3.8-flash', 'low'],
    ['gemini-4-carbon', 'low'],
  ],
  current: [
    ['gemini-3.8-flash', 'medium'],
    ['claude-haiku-5-5', 'medium'],
  ],
  standard: [
    ['claude-sonnet-5-5', 'medium'],
    ['gemini-4-hydrogen', 'medium'],
  ],
  writing: [
    ['claude-sonnet-5-5', 'high'],
    ['gemini-4-neon', 'medium'],
  ],
  code: [
    ['claude-sonnet-5-5', 'high'],
    ['gemini-4-neon', 'high'],
  ],
  longInput: [
    ['gemini-4-hydrogen', 'high'],
    ['claude-sonnet-5-5', 'medium'],
  ],
  reasoning: [
    ['claude-opus-5-5', 'high'],
    ['gemini-4-neon', 'high'],
    ['claude-sonnet-5-5', 'high'],
  ],
  heavy: [
    ['claude-fable-5-2', 'high'],
    ['claude-opus-5-5', 'xhigh'],
    ['gemini-4-neon', 'xhigh'],
  ],
};

const GREETING = /^(oi|ola|hola|hi|hello|hey|bom dia|boa tarde|boa noite|buenos dias|buenas|obrigad[oa]|gracias|thanks|thank you|valeu|ok|okay|perfeito|beleza|show|top)\b[\s!.?]*$/;
const CODE =
  /```|\bselect\b[\s\S]{1,200}\bfrom\b|\b(function|const|def|import|export|typescript|javascript|python|sql|regex|json|yaml|api|endpoint|stack ?trace|traceback|exception|null pointer|compil|refator|refactor|debug|bug|script|query|prisma|react|next\.?js|docker|bash|powershell)\b|\w+\(\)|=>|\{\s*\n/;
const REASONING =
  /\b(analis|analys|compar|estrateg|strateg|arquitet|architect|planej|planif|plan de|plano de|avali|evalu|trade-?off|prova|demonstr|prove|otimiz|optimi|justific|diagnost|cenario|scenario|risco|riesgo|risk|decid|decision|recomend|recommend|priorit|viabilidad|viabilidade|feasib|modelo de negocio|business model|matematic|calcul|equac|ecuaci|equation|por que|por qu[eé]|why)/;
const DEBUG =
  /\b(porque e que|por que|erro|error|falha|falla|fail|nao funciona|no funciona|not working|doesn'?t work|crash|quebr|rompe|broken)/;
const HEAVY =
  /\b(pensa (com calma|bem|a fundo|profundamente)|piensa (con calma|bien|a fondo)|think (hard|deeply|carefully)|analise profunda|analisis profundo|deep dive|em profundidade|en profundidad|in depth|exaustiv|exhaustiv|passo a passo detalhad|paso a paso detallad|rigoros|rigurous|rigorous)/;
const WRITING =
  /\b(redig|redact|escrev|escrib|write|elabor|rascunh|borrador|draft|proposta|propuesta|proposal|relatorio|informe|report|artigo|articulo|article|ensaio|ensayo|essay|carta|letter|e-?mail|correo|documento|document|post|roteiro|guion|script de|apresentac|presentac|pitch|edital|convocatoria)/;
const LIGHT_EDIT =
  /\b(traduz|traduc|translat|corrig|correg|correct|revis|ortograf|gramat|grammar|resum|summar|reformul|rephrase|parafrase|paraphras|lista|list|define|definic|o que e|que es|what is)/;
const CURRENT =
  /\b(hoje|agora|atual|actual|current|ultim[oa]s?|latest|noticia|news|preco|precio|price|cotac|cotiz|esta semana|this week|recente|reciente|recent|lancament|lanzamiento|release|202[5-9]|clima|tempo em|weather)/;

function normalize(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/**
 * Classifica a mensagem. Ordem importa: sinais caros primeiro, depois os baratos.
 * `previous` é a escolha da resposta anterior, usada quando a mensagem é uma continuação curta.
 */
export function classifyAthenaTask(opts: {
  content: string;
  /** Tamanho dos anexos da mensagem: conta no comprimento, mas não é lido pelas regras. */
  extraChars?: number;
  webSearch: boolean;
  previous?: AutoPick | null;
  contextChars?: number;
}): Profile | 'followUp' {
  const raw = opts.content.trim();
  const text = normalize(raw);
  const len = raw.length + (opts.extraChars ?? 0);

  if (GREETING.test(text)) return 'quick';

  const code = CODE.test(raw) || CODE.test(text);
  const reasoningHits = new Set(Array.from(text.matchAll(new RegExp(REASONING.source, 'g')), (m) => m[1])).size;
  const reasoning = reasoningHits > 0;
  const heavy = HEAVY.test(text);
  const writing = WRITING.test(text);
  const lightEdit = LIGHT_EDIT.test(text);
  const current = opts.webSearch && CURRENT.test(text);

  if (heavy && (reasoning || code || len > 1500)) return 'heavy';
  if (reasoning && code && len > 6000) return 'heavy';
  if (code && (reasoning || DEBUG.test(text) || len > 3000)) return 'reasoning';
  if (len > 15_000) return lightEdit ? 'longInput' : reasoning ? 'reasoning' : 'longInput';
  if (reasoningHits >= 3 || (reasoning && len > 400)) return 'reasoning';
  if (code) return 'code';
  if (writing && !lightEdit) return 'writing';
  if (current) return 'current';
  if (lightEdit && len < 2500) return 'quick';
  if (reasoning) return 'standard';
  if (writing) return 'writing';

  if (opts.previous && len < 240) return 'followUp';
  if (len < 120 && (opts.contextChars ?? 0) < 4000) return 'quick';
  return 'standard';
}

function pick(candidates: Candidate[], available: (model: AssistantModel) => boolean): AutoPick[] {
  const out: AutoPick[] = [];
  for (const [id, effort] of candidates) {
    const model = findAssistantModel(id);
    if (!model || !available(model)) continue;
    out.push({ model, effort: clampEffort(model, effort) });
  }
  return out;
}

export function routeAthenaTurn(opts: {
  content: string;
  extraChars?: number;
  webSearch: boolean;
  providers: { anthropic: boolean; gemini: boolean };
  previous?: AutoPick | null;
  contextChars?: number;
}): AutoRoute {
  const available = (model: AssistantModel) =>
    model.provider === 'anthropic' ? opts.providers.anthropic : opts.providers.gemini;
  const reason = classifyAthenaTask(opts);

  let picks: AutoPick[];
  if (reason === 'followUp' && opts.previous && available(opts.previous.model)) {
    // Uma continuação curta não justifica Fable outra vez.
    picks =
      opts.previous.model.id === 'claude-fable-5-2'
        ? pick(PROFILES.reasoning, available)
        : [opts.previous, ...pick(PROFILES.standard, available)];
  } else {
    picks = pick(PROFILES[reason === 'followUp' ? 'standard' : reason], available);
  }
  if (!picks.length) picks = pick(PROFILES.standard, () => true);

  const seen = new Set<string>();
  const unique = picks.filter((item) => (seen.has(item.model.id) ? false : (seen.add(item.model.id), true)));
  const [first, ...fallbacks] = unique;
  return { ...first, reason, fallbacks };
}

/** Degrau seguinte para cada modelo: rápido → equilíbrio → análise → pesado. */
const NEXT_TIER: Record<string, Profile> = {
  'claude-haiku-5-5': 'standard',
  'claude-haiku-4-5': 'standard',
  'gemini-3.8-flash': 'standard',
  'gemini-4-carbon': 'standard',
  'gemini-2.5-flash': 'standard',
  'claude-sonnet-5-5': 'reasoning',
  'claude-sonnet-4-6': 'reasoning',
  'gemini-4-hydrogen': 'reasoning',
  'claude-opus-5-5': 'heavy',
  'claude-opus-4-6': 'heavy',
  'claude-fable-5-1': 'heavy',
  'gemini-4-neon': 'heavy',
};

/** Vazio quando a resposta já veio do degrau mais alto (Fable 5.2). */
export function escalateAthenaPick(
  modelId: string | null | undefined,
  providers: { anthropic: boolean; gemini: boolean },
): AutoPick[] {
  const tier = modelId ? NEXT_TIER[modelId] : 'standard';
  if (!tier) return [];
  const available = (model: AssistantModel) => (model.provider === 'anthropic' ? providers.anthropic : providers.gemini);
  return pick(PROFILES[tier], available).filter((item) => item.model.id !== modelId);
}
