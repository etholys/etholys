export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { prisma } from '@/lib/prisma';
import {
  openPullRequestFromProject,
  triggerContaboDeploy,
} from '@/lib/lab-anvil/git-sync';
import { evaluatePublishGate } from '@/lib/lab-anvil/safety/publish-gate';

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST — fluxo completo desde o Lab:
 * 1) (opcional) cria PR no GitHub com o working copy
 * 2) dispara webhook Contabo (ANVIL_CONTABO_DEPLOY_WEBHOOK)
 *
 * Body: { createPr?: boolean, title?, body?, branch?, skipPr?: boolean }
 */
export async function POST(req: Request, ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) {
    return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 });
  }
  if (!access.isOwner) {
    return NextResponse.json({ error: 'Só owners podem fazer ship' }, { status: 403 });
  }

  const { id: projectId } = await ctx.params;
  if (!(await canAccessProject(access, projectId))) {
    return NextResponse.json({ error: 'Sem acesso' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const skipPr = body.skipPr === true || body.createPr === false;
  const verifyOverride = body.verifyOverride === true;
  const allowMigrations = body.allowMigrations === true;

  const agent = await prisma.labAnvilAgent.findUnique({
    where: { projectId },
    select: { memoryJson: true },
  });
  const memory = agent?.memoryJson;
  const verifyPassed =
    memory &&
    typeof memory === 'object' &&
    !Array.isArray(memory) &&
    (memory as { lastVerify?: { ok?: boolean } }).lastVerify?.ok === true;

  const gate = await evaluatePublishGate({
    projectId,
    isOwner: access.isOwner,
    verifyPassed: !!verifyPassed,
    verifyOverridden: verifyOverride,
    shipIncludesMigrations: allowMigrations,
  });
  if (!gate.ok && body.force !== true) {
    return NextResponse.json({ error: 'Ship bloqueado', gate }, { status: 400 });
  }

  try {
    let pr: Awaited<ReturnType<typeof openPullRequestFromProject>> | null = null;
    if (!skipPr) {
      pr = await openPullRequestFromProject({
        projectId,
        title: typeof body.title === 'string' ? body.title : undefined,
        body: typeof body.body === 'string' ? body.body : undefined,
        branchName: typeof body.branchName === 'string' ? body.branchName : undefined,
        authorName: access.email.split('@')[0] || 'anvil',
        authorEmail: access.email,
      });
    }

    const deploy = await triggerContaboDeploy({
      projectId,
      prUrl: pr?.prUrl,
      branch: typeof body.branch === 'string' ? body.branch : pr?.branch || 'main',
      note: typeof body.note === 'string' ? body.note : gate.snapshotNote,
      allowMigrations,
    });

    return NextResponse.json({ gate, pr, deploy });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Erro no ship' },
      { status: 400 },
    );
  }
}
