export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireLabAccessForSession } from '@/lib/lab/access';
import { prisma } from '@/lib/prisma';

type Ctx = { params: { id: string } };

/** 👍 (1), 👎 (-1) ou limpar (0) numa resposta da própria pessoa. */
export async function PATCH(req: Request, { params }: Ctx) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });

  let body: { rating?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 });
  }
  if (body.rating !== 1 && body.rating !== -1 && body.rating !== 0) {
    return NextResponse.json({ error: 'Avaliação inválida.' }, { status: 400 });
  }

  const message = await prisma.labAthenaMessage.findFirst({
    where: { id: params.id, role: 'assistant', chat: { ownerId: user.userId } },
    select: { id: true },
  });
  if (!message) return NextResponse.json({ error: 'Resposta não encontrada.' }, { status: 404 });

  await prisma.labAthenaMessage.update({
    where: { id: message.id },
    data: { rating: body.rating === 0 ? null : body.rating },
  });
  return NextResponse.json({ ok: true });
}
