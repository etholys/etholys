export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireLabAccessForSession } from '@/lib/lab/access';
import { athenaEventStream, executeAthenaTurn } from '@/lib/lab-athena/execute';

type Ctx = { params: { id: string } };

export async function POST(req: Request, { params }: Ctx) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });

  let body: {
    content?: string;
    modelId?: string;
    effort?: string;
    webSearch?: boolean;
    retryOf?: string;
    attachmentIds?: string[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 });
  }

  return athenaEventStream(req, (send) =>
    executeAthenaTurn({
      userId: user.userId,
      chatId: params.id,
      content: body.content || '',
      modelId: body.modelId,
      effort: body.effort,
      webSearch: body.webSearch,
      retryOf: typeof body.retryOf === 'string' ? body.retryOf : null,
      attachmentIds: Array.isArray(body.attachmentIds) ? body.attachmentIds : null,
      signal: req.signal,
      send,
    }),
  );
}
