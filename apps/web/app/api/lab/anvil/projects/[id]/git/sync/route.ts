export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { syncProjectFromGithub } from '@/lib/lab-anvil/git-sync';

type Ctx = { params: Promise<{ id: string }> };

/** POST — puxa ficheiros do GitHub para o working copy ANVIL */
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
  const paths = Array.isArray(body.paths)
    ? body.paths.map((p: unknown) => String(p || '').trim()).filter(Boolean)
    : undefined;

  try {
    const result = await syncProjectFromGithub({
      projectId,
      updatedById: access.userId,
      paths,
      maxFiles: typeof body.maxFiles === 'number' ? body.maxFiles : undefined,
    });
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Erro no sync GitHub' },
      { status: 400 },
    );
  }
}
