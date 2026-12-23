/**
 * Helpers de browser para as APIs ANVIL: leitor SSE e pedidos longos via `longJsonResponse`.
 * Sem imports de servidor — usado pela página /lab/anvil.
 */

export async function readSse(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: string, data: unknown) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = 'message';
      const dataLines: string[] = [];
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event: ')) event = line.slice(7).trim();
        else if (line.startsWith('data: ')) dataLines.push(line.slice(6));
      }
      if (!dataLines.length) continue;
      try {
        onEvent(event, JSON.parse(dataLines.join('\n')));
      } catch {
        /* ignore malformed chunk */
      }
    }
  }
}

export type LongFetchResult<T> = { ok: boolean; status: number; data: T & { error?: string } };

/** Texto legível para respostas que não são JSON (ex.: página HTML 502/524 do proxy). */
export function describeHttpFailure(status: number, text: string): string {
  if (status === 524 || /A timeout occurred|Error code 524/i.test(text)) {
    return 'O servidor demorou demasiado a responder (timeout do proxy). A operação pode ter continuado — actualiza o estado.';
  }
  if (status === 502 || status === 503) return `Servidor indisponível (${status}) — tenta de novo dentro de momentos.`;
  return `Resposta inesperada do servidor (${status}).`;
}

/**
 * POST que aguenta operações de minutos: pede SSE e espera o evento `result`.
 * Nunca lança por resposta não-JSON; devolve `{ ok:false, data:{ error } }`.
 */
export async function postLongJson<T = Record<string, unknown>>(
  url: string,
  body: unknown,
  init: { signal?: AbortSignal } = {},
): Promise<LongFetchResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body ?? {}),
      signal: init.signal,
    });
  } catch (e) {
    return { ok: false, status: 0, data: { error: e instanceof Error ? e.message : 'Falha de rede' } as T & { error?: string } };
  }
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/event-stream') && res.body) {
    let result: { status: number; body: unknown } | null = null;
    try {
      await readSse(res.body, (event, data) => {
        if (event === 'result') result = data as { status: number; body: unknown };
      });
    } catch {
      /* ligação cortada — tratado abaixo */
    }
    if (!result) {
      return {
        ok: false,
        status: 0,
        data: { error: 'Ligação interrompida antes do resultado — actualiza o estado.' } as T & { error?: string },
      };
    }
    const r = result as { status: number; body: unknown };
    return { ok: r.status >= 200 && r.status < 300, status: r.status, data: (r.body ?? {}) as T & { error?: string } };
  }
  const text = await res.text().catch(() => '');
  try {
    return { ok: res.ok, status: res.status, data: JSON.parse(text) };
  } catch {
    return { ok: false, status: res.status, data: { error: describeHttpFailure(res.status, text) } as T & { error?: string } };
  }
}
