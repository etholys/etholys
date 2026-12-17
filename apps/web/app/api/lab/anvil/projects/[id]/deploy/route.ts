export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { runDeployTarget } from '@/lib/lab-anvil/deploy';

type Ctx = { params: Promise<{ id: string }> };

/** POST { targetId } — dispara webhook Contabo/custom/staging (F3) */
export async function POST(req: Request, ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) {
    return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 });
  }

  const { id: projectId } = await ctx.params;
  if (!(await canAccessProject(access, projectId))) {
    return NextResponse.json({ error: 'Sem acesso' }, { status: 403 });
  }
  if (!access.isOwner) {
    return NextResponse.json({ error: 'Só owners podem fazer deploy' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const targetId = String(body.targetId || '').trim();
  if (!targetId) {
    return NextResponse.json({ error: 'targetId requerido' }, { status: 400 });
  }

  const url = new URL(req.url);
  const baseUrl =
    process.env.NEXTAUTH_URL ||
    process.env.APP_URL ||
    `${url.protocol}//${url.host}`;

  try {
    const { target, result } = await runDeployTarget({
      projectId,
      targetId,
      baseUrl,
    });
    return NextResponse.json({ target, result }, { status: result.ok ? 200 : 502 });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Erro no deploy' },
      { status: 400 },
    );
  }
}
