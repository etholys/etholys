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

export function coalesceTurns(
  messages: Array<{ role: string; content: string }>,
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const message of messages) {
    const role = message.role === 'assistant' ? 'assistant' : message.role === 'user' ? 'user' : null;
    if (!role) continue;
    const text = message.content.trim().slice(0, 20_000);
    if (!text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === role) prev.content = `${prev.content}\n\n${text}`;
    else out.push({ role, content: text });
  }
  while (out[0]?.role === 'assistant') out.shift();
  return out.slice(-40);
}
