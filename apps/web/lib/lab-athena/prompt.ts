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
export function anthropicCachedPayload(system: string, messages: Array<{ role: 'user' | 'assistant'; content: string }>) {
  const ephemeral = { type: 'ephemeral' as const };
  return {
    system: [{ type: 'text', text: system, cache_control: ephemeral }],
    messages: messages.map((m, i) =>
      i === messages.length - 1
        ? { role: m.role, content: [{ type: 'text', text: m.content, cache_control: ephemeral }] }
        : { role: m.role, content: m.content },
    ),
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

export function coalesceTurns(
  messages: Array<{ role: string; content: string }>,
  limits: TurnLimits = TURN_LIMITS.anthropic,
): Array<{ role: 'user' | 'assistant'; content: string }> {
  let out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  messages.forEach((message, index) => {
    const role = message.role === 'assistant' ? 'assistant' : message.role === 'user' ? 'user' : null;
    if (!role) return;
    const cap = index === messages.length - 1 ? limits.lastChars : limits.historyChars;
    const text = message.content.trim().slice(0, cap);
    if (!text) return;
    const prev = out[out.length - 1];
    if (prev && prev.role === role) prev.content = `${prev.content}\n\n${text}`;
    else out.push({ role, content: text });
  });
  out = out.slice(-40);
  let total = out.reduce((sum, turn) => sum + turn.content.length, 0);
  while (out.length > 1 && total > limits.totalChars) total -= out.shift()!.content.length;
  while (out[0]?.role === 'assistant') out.shift();
  return out;
}
