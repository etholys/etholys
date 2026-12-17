export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { openPullRequestFromProject } from '@/lib/lab-anvil/git-sync';

type Ctx = { params: Promise<{ id: string }> };

/** POST — cria branch + commit + PR no GitHub a partir do working copy */
export async function POST(req: Request, ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) {
    return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 });
  }
  if (!access.isOwner) {
    return NextResponse.json({ error: 'Só owners podem abrir PR' }, { status: 403 });
  }

  const { id: projectId } = await ctx.params;
  if (!(await canAccessProject(access, projectId))) {
    return NextResponse.json({ error: 'Sem acesso' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));

  try {
    const result = await openPullRequestFromProject({
      projectId,
      title: typeof body.title === 'string' ? body.title : undefined,
      body: typeof body.body === 'string' ? body.body : undefined,
      branchName: typeof body.branchName === 'string' ? body.branchName : undefined,
      authorName: access.email.split('@')[0] || 'anvil',
      authorEmail: access.email,
    });
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Erro ao criar PR' },
      { status: 400 },
    );
  }
}
