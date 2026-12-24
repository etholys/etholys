export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireLabAccessForSession } from '@/lib/lab/access';
import { prisma } from '@/lib/prisma';

type Ctx = { params: { id: string } };

export async function GET(_req: Request, { params }: Ctx) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });

  const row = await prisma.labAthenaAttachment.findFirst({
    where: { id: params.id, ownerId: user.userId },
    select: { name: true, mimeType: true, data: true },
  });
  if (!row) return NextResponse.json({ error: 'Anexo não encontrado.' }, { status: 404 });

  return new Response(Buffer.from(row.data), {
    headers: {
      'Content-Type': row.mimeType,
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** Tira um anexo do composer antes de enviar. Depois de enviado, só sai com a conversa. */
export async function DELETE(_req: Request, { params }: Ctx) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });
  await prisma.labAthenaAttachment.deleteMany({ where: { id: params.id, ownerId: user.userId, messageId: null } });
  return NextResponse.json({ ok: true });
}
