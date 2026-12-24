import 'server-only';

import { getLlmApiKey } from '@/lib/llm-client';
import { hasGeminiApiKey } from '@/lib/gemini-client';
import { usageFromAnthropicResponse, usageFromGeminiMetadata, type LlmUsageSnapshot } from '@/lib/llm-usage';
import { geminiThinkingConfig, type AssistantModel, type EffortId } from '@/lib/lab-athena/models';
import { anthropicCachedPayload } from '@/lib/lab-athena/prompt';
import { geminiParts, type TurnMessage } from '@/lib/lab-athena/attachments';
import {
  consumeAnthropicEvent,
  consumeGeminiChunk,
  effortRejected,
  explainProviderFailure,
  mergeAnthropicUsage,
  readGeminiUsage,
  type AnthropicUsage,
  type GeminiUsage,
  type StreamPiece,
} from '@/lib/lab-athena/parse';

const ANTHROPIC_VERSION = '2026-10-21';
const TURN_TIMEOUT_MS = 180_000;

export class AthenaTurnError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AthenaTurnError';
  }
}

type TurnOpts = {
  model: AssistantModel;
  effort: EffortId;
  webSearch: boolean;
  system: string;
  messages: TurnMessage[];
  signal?: AbortSignal;
  onPiece: (piece: StreamPiece) => void;
  /** Chamado no fim, também quando a resposta é interrompida, para o custo ficar registado. */
  onUsage?: (usage: LlmUsageSnapshot) => void;
};

export async function streamAthenaCompletion(opts: TurnOpts): Promise<void> {
  if (!opts.messages.length) throw new AthenaTurnError('A conversa está vazia.');
  if (opts.model.provider === 'anthropic') {
    await streamAnthropic(opts);
    return;
  }
  if (!hasGeminiApiKey()) throw new AthenaTurnError('A chave da API Gemini não está configurada.');
  await streamGemini(opts);
}

function linkTurn(parent?: AbortSignal): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TURN_TIMEOUT_MS);
  const onParent = () => controller.abort();
  if (parent?.aborted) controller.abort();
  else parent?.addEventListener('abort', onParent);
  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParent);
    },
  };
}

async function streamAnthropic(opts: TurnOpts): Promise<void> {
  const key = getLlmApiKey();
  const linked = linkTurn(opts.signal);
  const base: Record<string, unknown> = {
    model: opts.model.id,
    max_tokens: 16384,
    stream: true,
    ...anthropicCachedPayload(opts.system, opts.messages),
  };
  if (opts.webSearch) {
    base.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }];
  }

  const usage: AnthropicUsage = {};
  const seen = new Set<string>();
  let response: Response;
  try {
    response = await postAnthropic(key, { ...base, output_config: { effort: opts.effort } }, linked.signal);
  if (!response.ok) {
    const errText = await response.text();
    const withoutTools = { ...base };
    delete withoutTools.tools;
    if (effortRejected(errText)) {
      response = await postAnthropic(key, base, linked.signal);
    } else if (opts.webSearch && /web_search|tool/i.test(errText)) {
      response = await postAnthropic(key, { ...withoutTools, output_config: { effort: opts.effort } }, linked.signal);
    } else {
      throw new AthenaTurnError(explainProviderFailure(response.status, errText));
    }
    if (!response.ok) {
      const again = await response.text();
      throw new AthenaTurnError(explainProviderFailure(response.status, again));
    }
  }

  const tools = new Map<number, { name: string; json: string }>();
  await readSse(response, (raw) => {
    let event: unknown;
    try {
      event = JSON.parse(raw);
    } catch {
      return;
    }
    if (event && typeof event === 'object' && (event as { type?: string }).type === 'error') {
      const message = (event as { error?: { message?: string } }).error?.message || '';
      throw new AthenaTurnError(explainProviderFailure(502, message));
    }
    mergeAnthropicUsage(event, usage);
    for (const piece of consumeAnthropicEvent(event, tools)) emitOnce(piece, seen, opts.onPiece);
  });
  } finally {
    linked.cancel();
    if (Object.keys(usage).length) opts.onUsage?.(usageFromAnthropicResponse(opts.model.id, usage, seen.size));
  }
}

async function streamGemini(opts: TurnOpts): Promise<void> {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  const linked = linkTurn(opts.signal);
  const generationConfig: Record<string, unknown> = { maxOutputTokens: 16384 };
  const thinking = geminiThinkingConfig(opts.model, opts.effort);
  if (thinking) generationConfig.thinkingConfig = thinking;

  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: opts.system }] },
    contents: opts.messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: geminiParts(m),
    })),
    generationConfig,
  };
  if (opts.webSearch) body.tools = [{ googleSearch: {} }];

  let usage: GeminiUsage | undefined;
  const seen = new Set<string>();
  let response: Response;
  try {
    response = await postGemini(key, opts.model.id, body, linked.signal);
    if (!response.ok) {
      const errText = await response.text();
      const config = body.generationConfig as Record<string, unknown>;
      if (effortRejected(errText) && config.thinkingConfig) {
        delete config.thinkingConfig;
        response = await postGemini(key, opts.model.id, body, linked.signal);
      } else if (opts.webSearch && /googleSearch|google_search|unknown name|tool/i.test(errText)) {
        body.tools = [{ google_search: {} }];
        response = await postGemini(key, opts.model.id, body, linked.signal);
      } else {
        throw new AthenaTurnError(explainProviderFailure(response.status, errText));
      }
      if (!response.ok) {
        const again = await response.text();
        throw new AthenaTurnError(explainProviderFailure(response.status, again));
      }
    }

    await readSse(response, (raw) => {
      let event: unknown;
      try {
        event = JSON.parse(raw);
      } catch {
        return;
      }
      usage = readGeminiUsage(event) ?? usage;
      for (const piece of consumeGeminiChunk(event)) emitOnce(piece, seen, opts.onPiece);
    });
  } finally {
    linked.cancel();
    if (usage) opts.onUsage?.(usageFromGeminiMetadata(opts.model.id, usage, seen.size));
  }
}

function emitOnce(piece: StreamPiece, seen: Set<string>, onPiece: (piece: StreamPiece) => void) {
  if (piece.type === 'search') {
    if (seen.has(piece.query)) return;
    seen.add(piece.query);
  }
  onPiece(piece);
}

async function postAnthropic(key: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  return fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': ANTHROPIC_VERSION,
    },
    body: JSON.stringify(body),
    signal,
  });
}

async function postGemini(
  key: string,
  modelId: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(key)}`;
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
}

async function readSse(response: Response, onEvent: (raw: string) => void): Promise<void> {
  if (!response.body) throw new AthenaTurnError('O modelo não devolveu resposta.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split('\n');
    buffer = chunks.pop() ?? '';
    for (const line of chunks) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      onEvent(data);
    }
  }
}
