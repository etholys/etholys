export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireLabAccessForSession } from '@/lib/lab/access';
import { athenaEventStream, executeAthenaTurn } from '@/lib/lab-athena/execute';

export async function POST(req: Request) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });

  let body: {
    content?: string;
    modelId?: string;
    effort?: string;
    webSearch?: boolean;
    projectId?: string | null;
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
      content: body.content || '',
      modelId: body.modelId,
      effort: body.effort,
      webSearch: body.webSearch,
      projectId: body.projectId,
      attachmentIds: Array.isArray(body.attachmentIds) ? body.attachmentIds : null,
      signal: req.signal,
      send,
    }),
  );
}
