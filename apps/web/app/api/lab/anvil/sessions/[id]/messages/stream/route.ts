export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { prisma } from '@/lib/prisma';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { runAnvilAgentLoop } from '@/lib/lab-anvil/agent/run-loop';

type Ctx = { params: Promise<{ id: string }> };

/** POST — mesmo que /messages mas com SSE de eventos do loop (tools + texto). */
export async function POST(req: Request, ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) {
    return new Response(JSON.stringify({ error: 'Acesso restrito' }), { status: 403 });
  }

  const { id: sessionId } = await ctx.params;
  const session = await prisma.labAnvilSession.findUnique({
    where: { id: sessionId },
    select: { id: true, projectId: true },
  });
  if (!session) {
    return new Response(JSON.stringify({ error: 'Sessão não encontrada' }), { status: 404 });
  }
  if (!(await canAccessProject(access, session.projectId))) {
    return new Response(JSON.stringify({ error: 'Sem acesso' }), { status: 403 });
  }

  const body = await req.json();
  const content = String(body.content || body.message || '').trim();
  const modelSelection = String(body.modelSelection || body.model || 'auto').trim() || 'auto';
  if (!content) {
    return new Response(JSON.stringify({ error: 'Mensagem vazia' }), { status: 400 });
  }

  const encoder = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream({
    start(controller) {
      // O loop continua e persiste mesmo que o browser feche a ligação.
      const send = (ev: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };
      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ping\n\n`));
        } catch {
          closed = true;
        }
      }, 15_000);

      (async () => {
        try {
          const result = await runAnvilAgentLoop({
            sessionId,
            userMessage: content,
            userId: access.userId,
            modelSelection,
            isOwner: access.isOwner,
            onEvent: (e) => send(e.type, e),
          });
          send('result', { blocked: result.blocked, messageId: result.message.id });
        } catch (e) {
          send('error', { message: e instanceof Error ? e.message : 'Erro' });
        } finally {
          clearInterval(heartbeat);
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          }
        }
      })();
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