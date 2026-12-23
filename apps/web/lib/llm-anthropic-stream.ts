/**
 * Acumula eventos SSE da Messages API (stream: true) no mesmo formato da resposta não-stream:
 * `content` (blocos text / tool_use / thinking), `stop_reason` e `usage`.
 */

export type AnthropicStreamUsage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};

type StreamEvent = {
  type?: string;
  index?: number;
  message?: { usage?: AnthropicStreamUsage; stop_reason?: string | null };
  content_block?: Record<string, unknown>;
  delta?: {
    type?: string;
    text?: string;
    partial_json?: string;
    thinking?: string;
    signature?: string;
    stop_reason?: string | null;
  };
  usage?: AnthropicStreamUsage;
  error?: { type?: string; message?: string };
};

export class AnthropicStreamError extends Error {
  constructor(
    message: string,
    public errorType: string,
  ) {
    super(message);
    this.name = 'AnthropicStreamError';
  }
}

export class AnthropicStreamAccumulator {
  private blocks: Array<Record<string, unknown>> = [];
  private partialJson = new Map<number, string>();
  stopReason: string | null = null;
  usage: AnthropicStreamUsage = {};
  done = false;

  /** Aplica um evento; devolve o texto novo (text_delta) para streaming na UI. */
  apply(ev: StreamEvent): string {
    switch (ev.type) {
      case 'message_start':
        if (ev.message?.usage) this.usage = { ...ev.message.usage };
        return '';
      case 'content_block_start': {
        const i = ev.index ?? this.blocks.length;
        this.blocks[i] = { ...(ev.content_block || {}) };
        if (this.blocks[i].type === 'tool_use') this.partialJson.set(i, '');
        return '';
      }
      case 'content_block_delta': {
        const i = ev.index ?? this.blocks.length - 1;
        const b = (this.blocks[i] ||= { type: 'text', text: '' });
        const d = ev.delta || {};
        if (d.type === 'text_delta' && typeof d.text === 'string') {
          b.text = `${typeof b.text === 'string' ? b.text : ''}${d.text}`;
          return d.text;
        }
        if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') {
          this.partialJson.set(i, `${this.partialJson.get(i) || ''}${d.partial_json}`);
        } else if (d.type === 'thinking_delta' && typeof d.thinking === 'string') {
          b.thinking = `${typeof b.thinking === 'string' ? b.thinking : ''}${d.thinking}`;
        } else if (d.type === 'signature_delta' && typeof d.signature === 'string') {
          b.signature = `${typeof b.signature === 'string' ? b.signature : ''}${d.signature}`;
        }
        return '';
      }
      case 'content_block_stop': {
        const i = ev.index ?? this.blocks.length - 1;
        const b = this.blocks[i];
        if (b?.type === 'tool_use') {
          const raw = this.partialJson.get(i) || '';
          try {
            b.input = raw.trim() ? JSON.parse(raw) : {};
          } catch {
            b.input = {};
          }
        }
        return '';
      }
      case 'message_delta':
        if (ev.delta?.stop_reason) this.stopReason = ev.delta.stop_reason;
        if (ev.usage) this.usage = { ...this.usage, ...ev.usage };
        return '';
      case 'message_stop':
        this.done = true;
        return '';
      case 'error':
        throw new AnthropicStreamError(ev.error?.message || 'stream error', ev.error?.type || 'error');
      default:
        return '';
    }
  }

  get content(): Array<Record<string, unknown>> {
    return this.blocks.filter(Boolean).map((b) => {
      if (b.type === 'tool_use' && b.input === undefined) return { ...b, input: {} };
      return b;
    });
  }
}

/** Divide um buffer SSE em eventos completos (`\n\n`); devolve os dados JSON e o resto. */
export function drainSseBuffer(buf: string): { events: StreamEvent[]; rest: string } {
  const events: StreamEvent[] = [];
  const normalized = buf.replace(/\r\n/g, '\n');
  let rest = normalized;
  let idx: number;
  while ((idx = rest.indexOf('\n\n')) >= 0) {
    const chunk = rest.slice(0, idx);
    rest = rest.slice(idx + 2);
    const data = chunk
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trimStart())
      .join('\n');
    if (!data || data === '[DONE]') continue;
    try {
      events.push(JSON.parse(data) as StreamEvent);
    } catch {
      /* fragmento inválido */
    }
  }
  return { events, rest };
}
