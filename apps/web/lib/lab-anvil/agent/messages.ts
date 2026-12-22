import type { LlmAnthropicTurnMessage } from '@/lib/llm-client';

const HISTORY_MAX_MESSAGES = 20;
const HISTORY_ASSISTANT_MAX_CHARS = 8000;

/**
 * Histórico para o modelo: só texto user/assistant (tool_use/tool_result antigos não são
 * reenviados — evita pares órfãos). Mensagens consecutivas do mesmo papel são fundidas.
 */
export function buildHistoryMessages(
  rows: Array<{ role: string; content: string }>,
  currentUserMessage: string,
): LlmAnthropicTurnMessage[] {
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  const push = (role: 'user' | 'assistant', content: string) => {
    const text = content.trim();
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += `\n\n${text}`;
    else out.push({ role, content: text });
  };
  for (const m of rows) {
    if (m.role === 'user') push('user', m.content);
    else if (m.role === 'assistant') push('assistant', m.content.slice(0, HISTORY_ASSISTANT_MAX_CHARS));
  }
  push('user', currentUserMessage);
  const recent = out.slice(-HISTORY_MAX_MESSAGES);
  while (recent.length && recent[0].role !== 'user') recent.shift();
  return recent;
}

const CONTEXT_COMPACT_THRESHOLD_CHARS = 280_000;
const KEEP_RECENT_TOOL_RESULT_MSGS = 4;
const COMPACTED_RESULT_CHARS = 1_200;

/**
 * Quando o contexto cresce demais, encurta tool_results antigos (mantém os últimos N intactos).
 * Só dispara acima do limiar para não invalidar o prompt cache a cada volta.
 */
export function compactOldToolResults(
  messages: LlmAnthropicTurnMessage[],
  thresholdChars = CONTEXT_COMPACT_THRESHOLD_CHARS,
): boolean {
  const size = messages.reduce(
    (s, m) => s + (typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length),
    0,
  );
  if (size < thresholdChars) return false;
  const toolMsgIdx = messages
    .map((m, i) => (Array.isArray(m.content) && m.role === 'user' ? i : -1))
    .filter((i) => i >= 0);
  const compactUpTo = toolMsgIdx.length - KEEP_RECENT_TOOL_RESULT_MSGS;
  let changed = false;
  for (let k = 0; k < compactUpTo; k++) {
    const m = messages[toolMsgIdx[k]];
    m.content = (m.content as Array<Record<string, unknown>>).map((b) => {
      if (b.type !== 'tool_result' || typeof b.content !== 'string') return b;
      if (b.content.length <= COMPACTED_RESULT_CHARS) return b;
      changed = true;
      return {
        ...b,
        content: `${b.content.slice(0, COMPACTED_RESULT_CHARS)}\n…[older tool output compacted — re-run the tool if needed]`,
      };
    });
  }
  return changed;
}
