export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { stopAgentTurn } from '@/lib/lab-anvil/agent/abort-registry';
import { usesRunnerWorkspace } from '@/lib/lab-anvil/runner/workspace';
import { workspaceAction } from '@/lib/lab-anvil/runner/client';

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST — pára já o turno do agente: aborta o pedido LLM em streaming e mata o comando
 * (run_command / verify) que estiver a correr no workspace da sessão.
 */
export async function POST(_req: Request, ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 });
  const { id } = await ctx.params;
  const session = await prisma.labAnvilSession.findUnique({
    where: { id },
    select: {
      id: true,
      projectId: true,
      project: { select: { workspaceKind: true, relation: true, repoUrl: true, defaultBranch: true } },
    },
  });
  if (!session) return NextResponse.json({ error: 'Sessão não encontrada' }, { status: 404 });
  if (!(await canAccessProject(access, session.projectId))) {
    return NextResponse.json({ error: 'Sem acesso' }, { status: 403 });
  }
  const stopped = stopAgentTurn(session.id);
  let cancelled = 0;
  if (usesRunnerWorkspace(session.project)) {
    try {
      cancelled = (await workspaceAction<{ cancelled: number }>(session.id, 'cancel', {}, 10_000)).cancelled;
    } catch {
      /* sem workspace ou runner antigo — o abort do pedido já fecha o comando */
    }
  }
  return NextResponse.json({ stopped, cancelledCommands: cancelled });
}
