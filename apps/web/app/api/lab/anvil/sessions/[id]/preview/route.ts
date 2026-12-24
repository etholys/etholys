export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { ensureSessionWorkspace, usesRunnerWorkspace } from '@/lib/lab-anvil/runner/workspace';
import { RunnerError } from '@/lib/lab-anvil/runner/client';
import {
  isPreviewEnabled,
  previewStatus,
  previewViewForSession,
  sessionPreviewOpenUrl,
  startSessionPreview,
  stopSessionPreview,
} from '@/lib/lab-anvil/preview-live/client';
import { longJsonResponse } from '@/lib/lab-anvil/long-response';

type Ctx = { params: Promise<{ id: string }> };

async function load(ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) return { error: NextResponse.json({ error: 'Acesso restrito' }, { status: 403 }) };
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
  return { access, session };
}

function fail(e: unknown) {
  const status = e instanceof RunnerError ? (e.status >= 400 && e.status < 600 ? e.status : 502) : 500;
  return NextResponse.json({ error: e instanceof Error ? e.message : 'Erro no preview' }, { status });
}

/** GET — estado do live preview; `openUrl` (handshake 2 min) quando está a correr para esta sessão. */
export async function GET(req: Request, ctx: Ctx) {
  const r = await load(ctx);
  if ('error' in r) return r.error;
  if (!isPreviewEnabled() || !usesRunnerWorkspace(r.session.project)) {
    return NextResponse.json({ enabled: false });
  }
  try {
    const view = previewViewForSession(await previewStatus(), r.session.id);
    const nextPath = new URL(req.url).searchParams.get('path') || '/';
    return NextResponse.json({
      enabled: true,
      preview: view,
      openUrl: view.phase === 'running' ? sessionPreviewOpenUrl(r.access.userId, r.session.id, nextPath) : null,
    });
  } catch (e) {
    return fail(e);
  }
}

/**
 * POST — { action: 'start' | 'restart' | 'stop', mode?: 'build' | 'dev', rebuild?, resetDb? }
 * (membros com acesso ao projeto). `build` (defeito) = next build + next start; `dev` = next dev.
 */
export async function POST(req: Request, ctx: Ctx) {
  const r = await load(ctx);
  if ('error' in r) return r.error;
  if (!isPreviewEnabled() || !usesRunnerWorkspace(r.session.project)) {
    return NextResponse.json({ error: 'Live preview desactivado neste servidor' }, { status: 400 });
  }
  const body = await req.json().catch(() => ({}));
  try {
    if (body.action === 'stop') {
      return NextResponse.json({ preview: previewViewForSession(await stopSessionPreview(r.session.id), r.session.id) });
    }
    if (body.action === 'start' || body.action === 'restart') {
      const { session, access } = r;
      // Primeiro clone da sessão pode demorar: SSE com pings quando o browser o pede.
      return longJsonResponse(req, async () => {
        try {
          await ensureSessionWorkspace(session.id, session.project);
          const out = await startSessionPreview(session.id, {
            resetDb: body.resetDb === true && access.isOwner,
            restart: body.action === 'restart',
            rebuild: body.rebuild === true,
            mode: body.mode === 'dev' ? 'dev' : 'build',
          });
          if (out.depsPending) return { status: 202, body: { depsPending: out.depsPending } };
          return { status: 200, body: { preview: previewViewForSession(out.status!, session.id) } };
        } catch (e) {
          const res = fail(e);
          return { status: res.status, body: await res.json() };
        }
      });
    }
    return NextResponse.json({ error: 'action inválida' }, { status: 400 });
  } catch (e) {
    return fail(e);
  }
}
