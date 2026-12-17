export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireLabAccessForSession } from '@/lib/lab/access';
import { prisma } from '@/lib/prisma';

type Ctx = { params: { id: string } };

export async function PATCH(req: Request, { params }: Ctx) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });

  const project = await prisma.labAthenaProject.findFirst({
    where: { id: params.id, ownerId: user.userId },
  });
  if (!project) return NextResponse.json({ error: 'Projeto não encontrado.' }, { status: 404 });

  let body: { name?: string; instructions?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 });
  }

  const data: { name?: string; instructions?: string } = {};
  if (typeof body.name === 'string') {
    const name = body.name.trim().slice(0, 80);
    if (!name) return NextResponse.json({ error: 'O projeto precisa de um nome.' }, { status: 400 });
    data.name = name;
  }
  if (typeof body.instructions === 'string') data.instructions = body.instructions.trim().slice(0, 8000);

  const updated = await prisma.labAthenaProject.update({ where: { id: project.id }, data });
  return NextResponse.json({ project: updated });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });
  const project = await prisma.labAthenaProject.findFirst({
    where: { id: params.id, ownerId: user.userId },
    select: { id: true },
  });
  if (!project) return NextResponse.json({ error: 'Projeto não encontrado.' }, { status: 404 });
  await prisma.labAthenaProject.delete({ where: { id: project.id } });
  return NextResponse.json({ ok: true });
}
