import { NextResponse } from 'next/server';

/**
 * Rotas lentas (verify, publish, terminal one-shot) passam o proxy Cloudflare (~100 s sem bytes ⇒
 * 524). Com `Accept: text/event-stream` a resposta é SSE: pings a cada 10 s e um evento final
 * `result` com `{ status, body }`. Sem esse header mantém-se JSON normal (scripts, testes).
 */
export type LongResult = { status: number; body: unknown };

const PING_MS = 10_000;

export function wantsEventStream(req: Request): boolean {
  return (req.headers.get('accept') || '').includes('text/event-stream');
}

export function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function longJsonResponse(req: Request, work: () => Promise<LongResult>): Promise<Response> {
  if (!wantsEventStream(req)) {
    const r = await work();
    return NextResponse.json(r.body, { status: r.status });
  }
  const encoder = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream({
    start(controller) {
      const write = (s: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(s));
        } catch {
          closed = true;
        }
      };
      write(': start\n\n');
      const ping = setInterval(() => write(': ping\n\n'), PING_MS);
      work()
        .then((r) => write(sseFrame('result', r)))
        .catch((e) =>
          write(sseFrame('result', { status: 500, body: { error: e instanceof Error ? e.message : 'Erro' } })),
        )
        .finally(() => {
          clearInterval(ping);
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          }
        });
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
