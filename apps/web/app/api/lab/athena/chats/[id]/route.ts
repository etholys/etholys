export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireLabAccessForSession } from '@/lib/lab/access';
import { attachmentMetaByMessage } from '@/lib/lab-athena/attachments-store';
import { resolveChatModel } from '@/lib/lab-athena/models';
import { prisma } from '@/lib/prisma';

type Ctx = { params: { id: string } };

async function owned(userId: string, id: string) {
  return prisma.labAthenaChat.findFirst({ where: { id, ownerId: userId } });
}

export async function GET(_req: Request, { params }: Ctx) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });
  const chat = await owned(user.userId, params.id);
  if (!chat) return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404 });

  const messages = await prisma.labAthenaMessage.findMany({
    where: { chatId: chat.id, replaced: false },
    orderBy: { createdAt: 'asc' },
    select: {
      rating: true,
      autoReason: true,
      id: true,
      role: true,
      content: true,
      searchQueries: true,
      modelId: true,
      effort: true,
      inputTokens: true,
      outputTokens: true,
      cacheReadTokens: true,
      cacheWriteTokens: true,
      costUsd: true,
      createdAt: true,
    },
  });
  const files = await attachmentMetaByMessage(
    messages.filter((message: { role: string }) => message.role === 'user').map((message: { id: string }) => message.id),
  );
  return NextResponse.json({
    chat,
    messages: messages.map((message: (typeof messages)[number]) => ({ ...message, attachments: files.get(message.id) ?? [] })),
  });
}

export async function PATCH(req: Request, { params }: Ctx) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });
  const chat = await owned(user.userId, params.id);
  if (!chat) return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404 });

  let body: {
    title?: string;
    modelId?: string;
    effort?: string;
    webSearch?: boolean;
    projectId?: string | null;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 });
  }

  const data: {
    title?: string;
    modelId?: string;
    effort?: string;
    webSearch?: boolean;
    projectId?: string | null;
  } = {};

  if (typeof body.title === 'string') {
    const title = body.title.trim().slice(0, 120);
    if (title) data.title = title;
  }
  if (body.modelId || body.effort) {
    const choice = resolveChatModel(body.modelId || chat.modelId, body.effort || chat.effort);
    data.modelId = choice.modelId;
    data.effort = choice.effort;
  }
  if (typeof body.webSearch === 'boolean') data.webSearch = body.webSearch;
  if (body.projectId === null) data.projectId = null;
  if (typeof body.projectId === 'string') {
    const project = await prisma.labAthenaProject.findFirst({
      where: { id: body.projectId, ownerId: user.userId },
      select: { id: true },
    });
    if (!project) return NextResponse.json({ error: 'Projeto não encontrado.' }, { status: 404 });
    data.projectId = project.id;
  }

  const updated = await prisma.labAthenaChat.update({ where: { id: chat.id }, data });
  return NextResponse.json({ chat: updated });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });
  const chat = await owned(user.userId, params.id);
  if (!chat) return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404 });
  await prisma.labAthenaChat.delete({ where: { id: chat.id } });
  return NextResponse.json({ ok: true });
}
