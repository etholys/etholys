export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { ensureSessionWorkspace, usesRunnerWorkspace } from '@/lib/lab-anvil/runner/workspace';
import { RunnerError, openTerminalStream, workspaceAction } from '@/lib/lab-anvil/runner/client';
import { sseFrame } from '@/lib/lab-anvil/long-response';

type Ctx = { params: Promise<{ id: string }> };

/** Terminal interactivo (PTY no runner) — só owners, como o antigo terminal one-shot. */
async function load(ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) return { error: NextResponse.json({ error: 'Acesso restrito' }, { status: 403 }) };
  if (!access.isOwner) return { error: NextResponse.json({ error: 'Terminal só para owners' }, { status: 403 }) };
  const { id } = await ctx.params;
  const session = await prisma.labAnvilSession.findUnique({
    where: { id },
    select: {
      id: true,
      projectId: true,
      project: { select: { workspaceKind: true, relation: true, repoUrl: true, defaultBranch: true } },
    },
  });
  if (!session) return { error: NextResponse.json({ error: 'Sessão não encontrada' }, { status: 404 }) };
  if (!(await canAccessProject(access, session.projectId))) {
    return { error: NextResponse.json({ error: 'Sem acesso' }, { status: 403 }) };
  }
  if (!usesRunnerWorkspace(session.project)) {
    return { error: NextResponse.json({ error: 'Workspace runner não activo neste projeto' }, { status: 400 }) };
  }
  return { access, session };
}

function fail(e: unknown) {
  const status = e instanceof RunnerError ? (e.status >= 400 && e.status < 600 ? e.status : 502) : 500;
  return NextResponse.json({ error: e instanceof Error ? e.message : 'Erro no terminal' }, { status });
}

/** POST — { action: 'open', cols, rows } | { action: 'input', termId, data } | 'resize' | 'close' */
export async function POST(req: Request, ctx: Ctx) {
  const r = await load(ctx);
  if ('error' in r) return r.error;
  const body = await req.json().catch(() => ({}));
  const id = r.session.id;
  try {
    switch (body.action) {
      case 'open':
        await ensureSessionWorkspace(id, r.session.project);
        return NextResponse.json(await workspaceAction(id, 'term-open', { cols: body.cols, rows: body.rows }));
      case 'input':
        return NextResponse.json(
          await workspaceAction(id, 'term-input', { termId: body.termId, data: String(body.data ?? '') }, 10_000),
        );
      case 'resize':
        return NextResponse.json(
          await workspaceAction(id, 'term-resize', { termId: body.termId, cols: body.cols, rows: body.rows }, 10_000),
        );
      case 'close':
        return NextResponse.json(await workspaceAction(id, 'term-close', {}, 10_000));
      default:
        return NextResponse.json({ error: 'action inválida' }, { status: 400 });
    }
  } catch (e) {
    return fail(e);
  }
}

/** GET ?termId= — SSE `data` (texto UTF-8 do PTY), `exit` quando a shell termina; pings a cada 15 s. */
export async function GET(req: Request, ctx: Ctx) {
  const r = await load(ctx);
  if ('error' in r) return r.error;
  const termId = new URL(req.url).searchParams.get('termId') || undefined;
  const upstreamAbort = new AbortController();
  let upstream: Response;
  try {
    upstream = await openTerminalStream(r.session.id, { termId, replay: true }, upstreamAbort.signal);
  } catch (e) {
    return fail(e);
  }
  const reader = upstream.body!.getReader();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let closed = false;
  const stream = new ReadableStream({
    start(controller) {
      const send = (s: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(s));
        } catch {
          closed = true;
        }
      };
      const ping = setInterval(() => send(': ping\n\n'), 15_000);
      req.signal.addEventListener('abort', () => {
        closed = true;
        upstreamAbort.abort();
      });
      (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            const text = decoder.decode(value, { stream: true });
            if (text) send(sseFrame('data', text));
          }
          send(sseFrame('exit', {}));
        } catch {
          /* cliente ou runner fechou */
        } finally {
          clearInterval(ping);
          upstreamAbort.abort();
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
      upstreamAbort.abort();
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
