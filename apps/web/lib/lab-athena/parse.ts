export type StreamPiece = { type: 'text'; text: string } | { type: 'search'; query: string };

type ToolBuf = { name: string; json: string };

export function consumeAnthropicEvent(event: unknown, tools: Map<number, ToolBuf>): StreamPiece[] {
  if (!event || typeof event !== 'object') return [];
  const row = event as {
    type?: string;
    index?: number;
    delta?: { type?: string; text?: string; partial_json?: string };
    content_block?: { type?: string; name?: string; input?: { query?: string } };
    error?: { message?: string };
  };
  const pieces: StreamPiece[] = [];
  const index = typeof row.index === 'number' ? row.index : 0;

  if (row.type === 'content_block_start' && row.content_block?.type === 'server_tool_use') {
    if (row.content_block.name === 'web_search') {
      tools.set(index, { name: 'web_search', json: '' });
      const query = row.content_block.input?.query;
      if (typeof query === 'string' && query.trim()) pieces.push({ type: 'search', query: query.trim() });
    }
  }

  if (row.type === 'content_block_delta') {
    const delta = row.delta;
    if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
      pieces.push({ type: 'text', text: delta.text });
    }
    if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
      const tool = tools.get(index);
      if (tool) tool.json += delta.partial_json;
    }
  }

  if (row.type === 'content_block_stop') {
    const tool = tools.get(index);
    if (tool?.name === 'web_search' && tool.json) {
      try {
        const parsed = JSON.parse(tool.json) as { query?: string };
        if (typeof parsed.query === 'string' && parsed.query.trim()) {
          pieces.push({ type: 'search', query: parsed.query.trim() });
        }
      } catch {
        /* JSON ainda incompleto — ignora */
      }
    }
    tools.delete(index);
  }

  return pieces;
}

export function consumeGeminiChunk(chunk: unknown): StreamPiece[] {
  if (!chunk || typeof chunk !== 'object') return [];
  const row = chunk as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      groundingMetadata?: { webSearchQueries?: string[] };
    }>;
  };
  const pieces: StreamPiece[] = [];
  const candidate = row.candidates?.[0];
  for (const part of candidate?.content?.parts ?? []) {
    if (part?.thought) continue;
    if (typeof part?.text === 'string' && part.text) pieces.push({ type: 'text', text: part.text });
  }
  for (const query of candidate?.groundingMetadata?.webSearchQueries ?? []) {
    if (typeof query === 'string' && query.trim()) pieces.push({ type: 'search', query: query.trim() });
  }
  return pieces;
}

export function explainProviderFailure(status: number, body: string): string {
  const text = body.slice(0, 800);
  if (/credit balance|insufficient.?quota|billing|payment required|purchase credits/i.test(text)) {
    return 'A conta da API não tem crédito para este pedido.';
  }
  if (status === 401 || status === 403 || /authentication|invalid.?api.?key|permission denied/i.test(text)) {
    return 'A chave da API recusou este modelo.';
  }
  if (
    status === 404 ||
    /not_found_error/i.test(text) ||
    /model.{0,40}(not found|does not exist|invalid)/i.test(text)
  ) {
    return 'Este modelo não está disponível nesta conta. Escolhe outro no seletor.';
  }
  if (status === 429 || /rate.?limit|overloaded|resource exhausted/i.test(text)) {
    return 'O modelo está sobrecarregado. Tenta de novo dentro de instantes.';
  }
  return 'O modelo não completou a resposta.';
}

export function effortRejected(body: string): boolean {
  return /output_config|effort|thinkingConfig|thinking_level|thinkingLevel|thinkingBudget|thinking_budget/i.test(body);
}
