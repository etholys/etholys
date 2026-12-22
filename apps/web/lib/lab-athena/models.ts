/**
 * Catálogo da Athena. Ids são os da API (Anthropic / Gemini), não o nome do produto.
 * Esforço: output_config.effort no Claude; thinkingLevel / thinkingBudget no Gemini.
 */

export type AthenaProvider = 'anthropic' | 'gemini';
export type EffortId = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ThinkingKind = 'level' | 'budget';

export type AssistantModel = {
  id: string;
  provider: AthenaProvider;
  label: string;
  blurb: { pt: string; es: string; en: string };
  efforts: EffortId[];
  defaultEffort: EffortId;
  /** current = geração que o seletor abre; earlier = ainda na conta, uma secção abaixo. */
  generation: 'current' | 'earlier';
  thinking: ThinkingKind;
};

const ALL: EffortId[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const TO_HIGH: EffortId[] = ['low', 'medium', 'high'];
const TO_MAX: EffortId[] = ['low', 'medium', 'high', 'max'];
const TO_XHIGH: EffortId[] = ['low', 'medium', 'high', 'xhigh'];

export const ASSISTANT_MODELS: AssistantModel[] = [
  {
    id: 'claude-fable-5-2',
    provider: 'anthropic',
    label: 'Fable 5.2',
    blurb: {
      pt: 'Raciocínio pesado e tarefas longas',
      es: 'Razonamiento pesado y tareas largas',
      en: 'Heavy reasoning and long tasks',
    },
    efforts: ALL,
    defaultEffort: 'high',
    generation: 'current',
    thinking: 'level',
  },
  {
    id: 'claude-opus-5-5',
    provider: 'anthropic',
    label: 'Opus 5.5',
    blurb: {
      pt: 'Trabalho longo, código e análise',
      es: 'Trabajo largo, código y análisis',
      en: 'Long work, code and analysis',
    },
    efforts: ALL,
    defaultEffort: 'medium',
    generation: 'current',
    thinking: 'level',
  },
  {
    id: 'claude-sonnet-5-5',
    provider: 'anthropic',
    label: 'Sonnet 5.5',
    blurb: {
      pt: 'O melhor equilíbrio entre velocidade e inteligência',
      es: 'El mejor equilibrio entre velocidad e inteligencia',
      en: 'The best balance of speed and intelligence',
    },
    efforts: ALL,
    defaultEffort: 'medium',
    generation: 'current',
    thinking: 'level',
  },
  {
    id: 'claude-haiku-5-5',
    provider: 'anthropic',
    label: 'Haiku 5.5',
    blurb: {
      pt: 'Rápido, para tarefas curtas',
      es: 'Rápido, para tareas cortas',
      en: 'Fast, for short tasks',
    },
    efforts: ALL,
    defaultEffort: 'medium',
    generation: 'current',
    thinking: 'level',
  },
  {
    id: 'claude-opus-4-6',
    provider: 'anthropic',
    label: 'Opus 4.6',
    blurb: { pt: 'Geração anterior', es: 'Generación anterior', en: 'Previous generation' },
    efforts: TO_MAX,
    defaultEffort: 'high',
    generation: 'earlier',
    thinking: 'level',
  },
  {
    id: 'claude-sonnet-4-6',
    provider: 'anthropic',
    label: 'Sonnet 4.6',
    blurb: { pt: 'Geração anterior', es: 'Generación anterior', en: 'Previous generation' },
    efforts: TO_MAX,
    defaultEffort: 'high',
    generation: 'earlier',
    thinking: 'level',
  },
  {
    id: 'claude-haiku-4-5',
    provider: 'anthropic',
    label: 'Haiku 4.5',
    blurb: { pt: 'Geração anterior, rápido', es: 'Generación anterior, rápido', en: 'Previous generation, fast' },
    efforts: TO_HIGH,
    defaultEffort: 'medium',
    generation: 'earlier',
    thinking: 'level',
  },
  {
    id: 'claude-fable-5-1',
    provider: 'anthropic',
    label: 'Fable 5.1',
    blurb: { pt: 'Geração anterior', es: 'Generación anterior', en: 'Previous generation' },
    efforts: ALL,
    defaultEffort: 'high',
    generation: 'earlier',
    thinking: 'level',
  },
  {
    id: 'gemini-4-neon',
    provider: 'gemini',
    label: 'Gemini 4 Neon',
    blurb: {
      pt: 'O Gemini mais capaz',
      es: 'El Gemini más capaz',
      en: 'The most capable Gemini',
    },
    efforts: TO_XHIGH,
    defaultEffort: 'high',
    generation: 'current',
    thinking: 'level',
  },
  {
    id: 'gemini-4-hydrogen',
    provider: 'gemini',
    label: 'Gemini 4 Hydrogen',
    blurb: {
      pt: 'Equilíbrio do Gemini 4',
      es: 'Equilibrio de Gemini 4',
      en: 'Gemini 4 balance',
    },
    efforts: TO_HIGH,
    defaultEffort: 'high',
    generation: 'current',
    thinking: 'level',
  },
  {
    id: 'gemini-4-carbon',
    provider: 'gemini',
    label: 'Gemini 4 Carbon',
    blurb: {
      pt: 'Rápido na família Gemini 4',
      es: 'Rápido en la familia Gemini 4',
      en: 'Fast in the Gemini 4 family',
    },
    efforts: TO_HIGH,
    defaultEffort: 'medium',
    generation: 'current',
    thinking: 'level',
  },
  {
    id: 'gemini-3.8-flash',
    provider: 'gemini',
    label: 'Gemini 3.8 Flash',
    blurb: {
      pt: 'Rápido, com pesquisa Google',
      es: 'Rápido, con búsqueda de Google',
      en: 'Fast, with Google Search',
    },
    efforts: TO_HIGH,
    defaultEffort: 'medium',
    generation: 'current',
    thinking: 'level',
  },
  {
    id: 'gemini-2.5-flash',
    provider: 'gemini',
    label: 'Gemini 2.5 Flash',
    blurb: { pt: 'Geração anterior', es: 'Generación anterior', en: 'Previous generation' },
    efforts: TO_HIGH,
    defaultEffort: 'medium',
    generation: 'earlier',
    thinking: 'budget',
  },
];

export const DEFAULT_MODEL_ID = 'claude-sonnet-5-5';

/** Não é um modelo: a Athena escolhe modelo e esforço por mensagem (lib/lab-athena/auto-route.ts). */
export const AUTO_MODEL_ID = 'auto';

export function isAutoModel(modelId: string | null | undefined): boolean {
  return modelId === AUTO_MODEL_ID;
}

/** O que a conversa guarda: `auto` passa tal como está; o resto passa pelo catálogo. */
export function resolveChatModel(
  modelId?: string | null,
  effort?: string | null,
): { modelId: string; effort: string } {
  if (isAutoModel(modelId)) return { modelId: AUTO_MODEL_ID, effort: 'medium' };
  const choice = resolveModelChoice(modelId, effort);
  return { modelId: choice.model.id, effort: choice.effort };
}

export const EFFORT_LABELS: Record<EffortId, { pt: string; es: string; en: string }> = {
  low: { pt: 'Baixo', es: 'Bajo', en: 'Low' },
  medium: { pt: 'Médio', es: 'Medio', en: 'Medium' },
  high: { pt: 'Alto', es: 'Alto', en: 'High' },
  xhigh: { pt: 'Extra', es: 'Extra', en: 'Extra' },
  max: { pt: 'Máximo', es: 'Máximo', en: 'Max' },
};

const EFFORT_ORDER: EffortId[] = ['max', 'xhigh', 'high', 'medium', 'low'];

export function findAssistantModel(modelId: string | null | undefined): AssistantModel | undefined {
  if (!modelId) return undefined;
  return ASSISTANT_MODELS.find((m) => m.id === modelId);
}

/** Desce um degrau quando o modelo não tem o esforço pedido (Máximo num Gemini, por exemplo). */
export function clampEffort(model: AssistantModel, effort: string | null | undefined): EffortId {
  const wanted = (effort || model.defaultEffort) as EffortId;
  if (model.efforts.includes(wanted)) return wanted;
  const start = EFFORT_ORDER.indexOf(wanted);
  const rest = start >= 0 ? EFFORT_ORDER.slice(start) : EFFORT_ORDER;
  for (const id of rest) {
    if (model.efforts.includes(id)) return id;
  }
  return model.defaultEffort;
}

export function resolveModelChoice(
  modelId?: string | null,
  effort?: string | null,
): { model: AssistantModel; effort: EffortId } {
  const model =
    findAssistantModel(modelId) ??
    findAssistantModel(DEFAULT_MODEL_ID) ??
    ASSISTANT_MODELS[0];
  return { model, effort: clampEffort(model, effort) };
}

export function geminiThinkingConfig(model: AssistantModel, effort: EffortId): Record<string, string | number> | null {
  if (model.provider !== 'gemini') return null;
  if (model.thinking === 'budget') {
    const budget = effort === 'low' ? 1024 : effort === 'high' || effort === 'xhigh' || effort === 'max' ? 24576 : 8192;
    return { thinkingBudget: budget };
  }
  const level =
    effort === 'low' ? 'LOW' : effort === 'medium' ? 'MEDIUM' : effort === 'xhigh' || effort === 'max' ? 'XHIGH' : 'HIGH';
  return { thinkingLevel: level };
}
