import 'server-only';

import { hasGeminiApiKey } from '@/lib/gemini-client';
import { hasLlmApiKey, LlmProviderError } from '@/lib/llm-client';
import { prisma } from '@/lib/prisma';
import { escalateAthenaPick, routeAthenaTurn, type AutoPick, type AutoReason } from '@/lib/lab-athena/auto-route';
import { clampEffort, findAssistantModel, isAutoModel, resolveChatModel, resolveModelChoice } from '@/lib/lab-athena/models';
import { buildAthenaSystemPrompt, coalesceTurns, titleFromMessage, TURN_LIMITS } from '@/lib/lab-athena/prompt';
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
  /** Refaz esta resposta (a última da conversa) com o modelo do degrau acima. */
  retryOf?: string | null;
  signal: AbortSignal;
  send: AthenaSend;
}): Promise<void> {
  const retryOf = opts.retryOf?.trim() || null;
  const content = opts.content.trim();
  if (!retryOf && !content) throw new AthenaTurnError('Escreve uma mensagem.');
  if (content.length > 100_000) throw new AthenaTurnError('A mensagem é demasiado longa.');

  const existing = opts.chatId
    ? await prisma.labAthenaChat.findFirst({
        where: { id: opts.chatId, ownerId: opts.userId },
      })
    : null;
  if ((opts.chatId || retryOf) && !existing) throw new AthenaTurnError('Conversa não encontrada.');
  const providers = { anthropic: hasLlmApiKey(), gemini: hasGeminiApiKey() };

  let escalation: AutoPick[] | null = null;
  if (retryOf && existing) {
    const target = await prisma.labAthenaMessage.findFirst({
      where: { id: retryOf, chatId: existing.id, role: 'assistant', replaced: false },
      select: { id: true, modelId: true, createdAt: true },
    });
    if (!target) throw new AthenaTurnError('Resposta não encontrada.');
    const later = await prisma.labAthenaMessage.count({
      where: { chatId: existing.id, replaced: false, createdAt: { gt: target.createdAt } },
    });
    if (later) throw new AthenaTurnError('Só dá para refazer a última resposta.');
    escalation = escalateAthenaPick(target.modelId, providers);
    if (!escalation.length) throw new AthenaTurnError('Esta resposta já veio do modelo mais forte.');
  }

  const choice = resolveChatModel(opts.modelId || existing?.modelId, opts.effort || existing?.effort);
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
          modelId: choice.modelId,
          effort: choice.effort,
          webSearch,
          ...(existing.title === 'Nova conversa' && content
            ? { title: titleFromMessage(content) }
            : {}),
        },
      })
    : await prisma.labAthenaChat.create({
        data: {
          ownerId: opts.userId,
          projectId,
          title: titleFromMessage(content),
          modelId: choice.modelId,
          effort: choice.effort,
          webSearch,
        },
      });

  const userMessage = retryOf
    ? null
    : await prisma.labAthenaMessage.create({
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
    userMessageId: userMessage?.id,
  });

  const history = await prisma.labAthenaMessage.findMany({
    where: { chatId: chat.id, replaced: false, ...(retryOf ? { id: { not: retryOf } } : {}) },
    orderBy: { createdAt: 'asc' },
    select: { role: true, content: true, modelId: true, effort: true },
  });
  const project = chat.projectId
    ? await prisma.labAthenaProject.findFirst({
        where: { id: chat.projectId, ownerId: opts.userId },
        select: { name: true, instructions: true },
      })
    : null;

  const auto = isAutoModel(chat.modelId);
  const plan: { picks: AutoPick[]; reason: AutoReason | null } = escalation
    ? { picks: escalation, reason: 'retry' }
    : auto
      ? planAutoTurn({ content, webSearch, history, instructions: project?.instructions, providers })
      : { picks: [resolveModelChoice(chat.modelId, chat.effort)], reason: null };
  const mayFallBack = auto || !!escalation;

  let text = '';
  const queries: string[] = [];
  let used: AutoPick = plan.picks[0];
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, web: 0, cost: 0, seen: false };

  const saveAssistant = async () => {
    if (!text.trim() && queries.length === 0) return null;
    return prisma.labAthenaMessage.create({
      data: {
        chatId: chat.id,
        role: 'assistant',
        content: text,
        searchQueries: queries.length ? queries : undefined,
        modelId: used.model.id,
        effort: used.effort,
        autoReason: plan.reason,
        ...(usage.seen
          ? {
              inputTokens: usage.input,
              outputTokens: usage.output,
              cacheReadTokens: usage.cacheRead,
              cacheWriteTokens: usage.cacheWrite,
              webSearches: usage.web,
              costUsd: usage.cost,
            }
          : {}),
      },
    });
  };

  /** Só depois de haver resposta nova é que a antiga sai do ecrã e do histórico. */
  const retire = async (saved: { id: string } | null) => {
    if (!saved || !retryOf) return;
    await prisma.labAthenaMessage.update({ where: { id: retryOf }, data: { replaced: true, rating: -1 } });
  };

  const system = buildAthenaSystemPrompt({
    webSearch,
    projectName: project?.name,
    instructions: project?.instructions,
  });

  try {
    for (let i = 0; i < plan.picks.length; i++) {
      used = plan.picks[i];
      opts.send({ type: 'route', auto, modelId: used.model.id, effort: used.effort, reason: plan.reason });
      try {
        await streamAthenaCompletion({
          model: used.model,
          effort: used.effort,
          webSearch,
          system,
          messages: coalesceTurns(history, TURN_LIMITS[used.model.provider]),
          signal: opts.signal,
          onUsage: (snapshot) => {
            usage.seen = true;
            usage.input += snapshot.inputTokens;
            usage.output += snapshot.outputTokens;
            usage.cacheRead += snapshot.cacheReadTokens;
            usage.cacheWrite += snapshot.cacheCreationTokens;
            usage.web += snapshot.webSearchRequests;
            usage.cost = Math.round((usage.cost + snapshot.estimatedCostUsd) * 1_000_000) / 1_000_000;
          },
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
        break;
      } catch (error) {
        const untouched = !text && queries.length === 0;
        const canRetry = mayFallBack && untouched && !opts.signal.aborted && i < plan.picks.length - 1;
        if (!canRetry || !(error instanceof AthenaTurnError || error instanceof LlmProviderError)) throw error;
        console.warn('[athena] auto fallback', used.model.id, error.message);
      }
    }
  } catch (error) {
    await retire(await saveAssistant());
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
  await retire(saved);
  await prisma.labAthenaChat.update({ where: { id: chat.id }, data: { updatedAt: new Date() } });
  opts.send({
    type: 'done',
    messageId: saved?.id,
    replacedMessageId: saved && retryOf ? retryOf : undefined,
    reason: plan.reason,
    title: chat.title,
    chatId: chat.id,
    modelId: used.model.id,
    effort: used.effort,
    usage: usage.seen ? usageForClient(usage) : null,
  });
}

function usageForClient(usage: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }) {
  return {
    inputTokens: usage.input,
    outputTokens: usage.output,
    cacheReadTokens: usage.cacheRead,
    cacheWriteTokens: usage.cacheWrite,
    costUsd: usage.cost,
  };
}

function planAutoTurn(opts: {
  content: string;
  webSearch: boolean;
  history: Array<{ role: string; content: string; modelId: string | null; effort: string | null }>;
  instructions?: string | null;
  providers: { anthropic: boolean; gemini: boolean };
}): { picks: AutoPick[]; reason: AutoReason } {
  const lastAnswer = [...opts.history].reverse().find((message) => message.role === 'assistant' && message.modelId);
  const lastModel = findAssistantModel(lastAnswer?.modelId);
  const previous = lastModel ? { model: lastModel, effort: clampEffort(lastModel, lastAnswer?.effort) } : null;
  const contextChars =
    opts.history.reduce((sum, message) => sum + message.content.length, 0) - opts.content.length + (opts.instructions?.length ?? 0);
  const route = routeAthenaTurn({
    content: opts.content,
    webSearch: opts.webSearch,
    providers: opts.providers,
    previous,
    contextChars,
  });
  return { picks: [{ model: route.model, effort: route.effort }, ...route.fallbacks], reason: route.reason };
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
