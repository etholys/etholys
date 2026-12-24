import { anthropicBlocks, type TurnAttachment, type TurnMessage } from '@/lib/lab-athena/attachments';

export function titleFromMessage(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return 'Nova conversa';
  if (line.length <= 72) return line;
  return `${line.slice(0, 71).trimEnd()}…`;
}

export function buildAthenaSystemPrompt(opts: {
  webSearch: boolean;
  projectName?: string | null;
  instructions?: string | null;
}): string {
  const lines = [
    'És a Athena, a assistente de trabalho interna da Etholys. Só pessoas com convite ao Lab te usam. Não és um produto para clientes.',
    'Ajudas a pensar, escrever, pesquisar, comparar, planear e organizar. Responde na língua da última mensagem da pessoa.',
    'Sê concreta. Usa listas e títulos quando organizam a resposta, e prosa quando a pergunta é curta.',
    'Não inventes citações, números, domínios, processos ou registos oficiais. Se não verificaste, diz o que falta confirmar.',
    'Ficheiros que a pessoa anexa chegam como <anexo nome="…">, como imagem ou como documento PDF. Baseia-te neles quando a pergunta for sobre eles e cita o nome do anexo quando ajudar.',
  ];
  if (opts.webSearch) {
    lines.push(
      'Tens pesquisa web neste turno. Usa-a quando a resposta depender de factos atuais, nomes já existentes, preços, notícias ou páginas públicas. Quando pesquisares, apoia a resposta no que encontraste.',
    );
  } else {
    lines.push('Neste turno a pesquisa web está desligada. Não finjas que consultaste a web.');
  }
  const instructions = opts.instructions?.trim();
  if (opts.projectName || instructions) {
    lines.push(
      `Projeto: ${opts.projectName?.trim() || 'sem nome'}.`,
      instructions
        ? `Instruções deste projeto, a seguir em todas as respostas:\n${instructions.slice(0, 8000)}`
        : 'Este projeto ainda não tem instruções próprias.',
    );
  }
  return lines.join('\n\n');
}

/**
 * Dois pontos de cache: o system (fixo por projeto) e a última mensagem. No turno seguinte a API
 * reencontra o prefixo anterior e cobra o histórico a ~10% do preço de entrada.
 */
export function anthropicCachedPayload(system: string, messages: TurnMessage[]) {
  const ephemeral = { type: 'ephemeral' as const };
  return {
    system: [{ type: 'text', text: system, cache_control: ephemeral }],
    messages: messages.map((m, i) => {
      const last = i === messages.length - 1;
      if (!last && !m.attachments?.length) return { role: m.role, content: m.content };
      const blocks = anthropicBlocks(m);
      if (last && blocks.length) blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: ephemeral };
      return { role: m.role, content: blocks };
    }),
  };
}

export type TurnLimits = {
  /** A mensagem atual vai inteira até este limite (a API já recusa acima de 100 mil). */
  lastChars: number;
  /** Cada mensagem anterior é cortada aqui. */
  historyChars: number;
  /** Acima disto caem as trocas mais antigas. */
  totalChars: number;
};

/** O Gemini aguenta e cobra menos contexto longo; o Claude reaproveita o histórico pela cache. */
export const TURN_LIMITS: Record<'anthropic' | 'gemini', TurnLimits> = {
  anthropic: { lastChars: 100_000, historyChars: 40_000, totalChars: 300_000 },
  gemini: { lastChars: 100_000, historyChars: 100_000, totalChars: 800_000 },
};

/** Os anexos não contam para estes limites; têm orçamento próprio (attachments.ts fitAttachments). */
export function coalesceTurns(
  messages: Array<{ role: string; content: string; attachments?: TurnAttachment[] }>,
  limits: TurnLimits = TURN_LIMITS.anthropic,
): TurnMessage[] {
  let out: TurnMessage[] = [];
  messages.forEach((message, index) => {
    const role = message.role === 'assistant' ? 'assistant' : message.role === 'user' ? 'user' : null;
    if (!role) return;
    const cap = index === messages.length - 1 ? limits.lastChars : limits.historyChars;
    const text = message.content.trim().slice(0, cap);
    const attachments = role === 'user' ? message.attachments ?? [] : [];
    if (!text && !attachments.length) return;
    const prev = out[out.length - 1];
    if (prev && prev.role === role) {
      prev.content = [prev.content, text].filter(Boolean).join('\n\n');
      if (attachments.length) prev.attachments = [...(prev.attachments ?? []), ...attachments];
    } else {
      out.push({ role, content: text, ...(attachments.length ? { attachments } : {}) });
    }
  });
  out = out.slice(-40);
  let total = out.reduce((sum, turn) => sum + turn.content.length, 0);
  while (out.length > 1 && total > limits.totalChars) total -= out.shift()!.content.length;
  while (out[0]?.role === 'assistant') out.shift();
  return out;
}
