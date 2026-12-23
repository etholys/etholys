export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { runProjectVerify, runWorkspaceVerify } from '@/lib/lab-anvil/safety/verify';
import { ensureSessionWorkspace, usesRunnerWorkspace } from '@/lib/lab-anvil/runner/workspace';
import { longJsonResponse } from '@/lib/lab-anvil/long-response';

type Ctx = { params: Promise<{ id: string }> };

/** Body: { scope?, sessionId? } — com sessionId + runner, typecheck no clone da sessão. */
export async function POST(req: Request, ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) {
    return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 });
  }

  const { id: projectId } = await ctx.params;
  if (!(await canAccessProject(access, projectId))) {
    return NextResponse.json({ error: 'Sem acesso' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const scope = body.scope === 'lint' ? 'lint' : 'typecheck';

  // tsc no workspace leva 1–3 min: SSE com pings (Accept: text/event-stream) evita o 524 do proxy.
  return longJsonResponse(req, async () => {
    try {
      if (typeof body.sessionId === 'string' && body.sessionId) {
        const session = await prisma.labAnvilSession.findUnique({
          where: { id: body.sessionId },
          select: {
            id: true,
            projectId: true,
            project: { select: { workspaceKind: true, relation: true, repoUrl: true, defaultBranch: true } },
          },
        });
        if (session && session.projectId === projectId && usesRunnerWorkspace(session.project)) {
          await ensureSessionWorkspace(session.id, session.project);
          const outcome = await runWorkspaceVerify({ projectId, sessionId: session.id });
          return { status: 200, body: { outcome } };
        }
      }
      const outcome = await runProjectVerify({ projectId, scope });
      return { status: 200, body: { outcome } };
    } catch (e) {
      return { status: 500, body: { error: e instanceof Error ? e.message : 'Verify falhou' } };
    }
  });
}
