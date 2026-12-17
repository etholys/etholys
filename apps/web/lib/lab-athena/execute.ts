import 'server-only';

import { LlmProviderError } from '@/lib/llm-client';
import { prisma } from '@/lib/prisma';
import { resolveModelChoice } from '@/lib/lab-athena/models';
import { buildAthenaSystemPrompt, coalesceTurns, titleFromMessage } from '@/lib/lab-athena/prompt';
import { AthenaTurnError, streamAthenaCompletion } from '@/lib/lab-athena/run-turn';

export type AthenaSend = (event: Record<string, unknown>) => void;

export async function executeAthenaTurn(opts: {
  userId: string;
  chatId?: string | null;
  content: string;
  modelId?: string | null;
  effort?: string | null;
  webSearch?: boolean | null;
  projectId?: string | null;
  signal: AbortSignal;
  send: AthenaSend;
}): Promise<void> {
  const content = opts.content.trim();
  if (!content) throw new AthenaTurnError('Escreve uma mensagem.');
  if (content.length > 100_000) throw new AthenaTurnError('A mensagem é demasiado longa.');

  const existing = opts.chatId
    ? await prisma.labAthenaChat.findFirst({
        where: { id: opts.chatId, ownerId: opts.userId },
      })
    : null;
  if (opts.chatId && !existing) throw new AthenaTurnError('Conversa não encontrada.');

  const choice = resolveModelChoice(opts.modelId || existing?.modelId, opts.effort || existing?.effort);
  const webSearch = opts.webSearch ?? existing?.webSearch ?? true;

  let projectId = existing?.projectId ?? null;
  if (!existing && opts.projectId) {
    const project = await prisma.labAthenaProject.findFirst({
      where: { id: opts.projectId, ownerId: opts.userId },
      select: { id: true },
    });
    if (!project) throw new AthenaTurnError('Projeto não encontrado.');
    projectId = project.id;
  }

  const chat = existing
    ? await prisma.labAthenaChat.update({
        where: { id: existing.id },
        data: {
          modelId: choice.model.id,
          effort: choice.effort,
          webSearch,
          ...(existing.title === 'Nova conversa'
            ? { title: titleFromMessage(content) }
            : {}),
        },
      })
    : await prisma.labAthenaChat.create({
        data: {
          ownerId: opts.userId,
          projectId,
          title: titleFromMessage(content),
          modelId: choice.model.id,
          effort: choice.effort,
          webSearch,
        },
      });

  const userMessage = await prisma.labAthenaMessage.create({
    data: { chatId: chat.id, role: 'user', content },
  });

  opts.send({
    type: 'meta',
    chat: {
      id: chat.id,
      title: chat.title,
      modelId: chat.modelId,
      effort: chat.effort,
      webSearch: chat.webSearch,
      projectId: chat.projectId,
      updatedAt: chat.updatedAt.toISOString(),
    },
    userMessageId: userMessage.id,
  });

  const history = await prisma.labAthenaMessage.findMany({
    where: { chatId: chat.id },
    orderBy: { createdAt: 'asc' },
    select: { role: true, content: true },
  });
  const project = chat.projectId
    ? await prisma.labAthenaProject.findFirst({
        where: { id: chat.projectId, ownerId: opts.userId },
        select: { name: true, instructions: true },
      })
    : null;

  let text = '';
  const queries: string[] = [];

  const saveAssistant = async () => {
    if (!text.trim() && queries.length === 0) return null;
    return prisma.labAthenaMessage.create({
      data: {
        chatId: chat.id,
        role: 'assistant',
        content: text,
        searchQueries: queries.length ? queries : undefined,
      },
    });
  };

  try {
    await streamAthenaCompletion({
      model: choice.model,
      effort: choice.effort,
      webSearch,
      system: buildAthenaSystemPrompt({
        webSearch,
        projectName: project?.name,
        instructions: project?.instructions,
      }),
      messages: coalesceTurns(history),
      signal: opts.signal,
      onPiece: (piece) => {
        if (piece.type === 'text') {
          text += piece.text;
          opts.send({ type: 'text', text: piece.text });
        } else {
          queries.push(piece.query);
          opts.send({ type: 'search', query: piece.query });
        }
      },
    });
  } catch (error) {
    await saveAssistant();
    if (opts.signal.aborted) return;
    if (opts.signal.aborted) return;
    if (error instanceof AthenaTurnError) throw error;
    if (error instanceof LlmProviderError) {
      throw new AthenaTurnError('A chave da API Claude não está configurada.');
    }
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new AthenaTurnError('O modelo demorou demasiado. Tenta um esforço mais baixo.');
    }
    console.error('[athena] turn failed', error);
    throw new AthenaTurnError('O modelo não completou a resposta.');
  }

  if (!text.trim()) throw new AthenaTurnError('O modelo não devolveu texto.');

  const saved = await saveAssistant();
  await prisma.labAthenaChat.update({ where: { id: chat.id }, data: { updatedAt: new Date() } });
  opts.send({
    type: 'done',
    messageId: saved?.id,
    title: chat.title,
    chatId: chat.id,
  });
}

export function athenaEventStream(req: Request, run: (send: AthenaSend) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send: AthenaSend = (event) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          /* o cliente já fechou */
        }
      };
      try {
        await run(send);
      } catch (error) {
        if (!req.signal.aborted) {
          const message =
            error instanceof AthenaTurnError ? error.message : 'O modelo não completou a resposta.';
          send({ type: 'error', message });
        }
      } finally {
        try {
          controller.close();
        } catch {
          /* já fechado */
        }
      }
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
