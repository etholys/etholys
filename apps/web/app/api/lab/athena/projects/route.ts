export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireLabAccessForSession } from '@/lib/lab/access';
import { prisma } from '@/lib/prisma';

export async function POST(req: Request) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });

  let body: { name?: string; instructions?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 });
  }

  const name = (body.name || '').trim().slice(0, 80);
  if (!name) return NextResponse.json({ error: 'O projeto precisa de um nome.' }, { status: 400 });

  const project = await prisma.labAthenaProject.create({
    data: {
      ownerId: user.userId,
      name,
      instructions: (body.instructions || '').trim().slice(0, 8000),
    },
  });
  return NextResponse.json({ project });
}
