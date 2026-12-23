export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { stopAgentTurn } from '@/lib/lab-anvil/agent/abort-registry';

type Ctx = { params: Promise<{ id: string }> };

/** POST — pára o turno do agente em curso nesta sessão (após a tool actual terminar). */
export async function POST(_req: Request, ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 });
  const { id } = await ctx.params;
  const session = await prisma.labAnvilSession.findUnique({ where: { id }, select: { id: true, projectId: true } });
  if (!session) return NextResponse.json({ error: 'Sessão não encontrada' }, { status: 404 });
  if (!(await canAccessProject(access, session.projectId))) {
    return NextResponse.json({ error: 'Sem acesso' }, { status: 403 });
  }
  return NextResponse.json({ stopped: stopAgentTurn(session.id) });
}
