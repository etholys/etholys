import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  llmStreamToolTurn,
  type LlmAnthropicTurnMessage,
  hasLlmApiKey,
} from '@/lib/llm-client';
import { buildAnvilRunnerSystemPrompt, buildAnvilToolSystemPrompt } from '../prompts';
import { checkProjectPolicy } from '../policy';
import type { LabAnvilProjectContext } from '../types';
import {
  ANVIL_AGENT_TOOLS,
  ANVIL_PREVIEW_TOOLS,
  ANVIL_RUNNER_TOOLS,
  ANVIL_TODO_TOOL,
  ANVIL_WRITE_TOOL_NAMES,
  normalizeTodos,
  scopeToolsForRole,
  type AnvilTodo,
} from './tool-definitions';
import { executeAnvilTool } from './execute-tool';
import { pickAnvilModelForTurn } from './auto-model';
import { ensureSessionWorkspace, usesRunnerWorkspace } from '../runner/workspace';
import { workspaceAction, type RunnerWorkspaceStatus } from '../runner/client';
import { isPreviewEnabled } from '../preview-live/client';
import { buildHistoryMessages, compactOldToolResults } from './messages';
import { beginAgentTurn, endAgentTurn } from './abort-registry';
import {
  MAX_MENTIONED_FILES,
  MENTION_MAX_LINES,
  buildMentionContext,
  extractMentions,
  type MentionedFile,
} from './mentions';

const MAX_TOOL_ITERATIONS_FILES = 12;
const MAX_TOOL_ITERATIONS_RUNNER = 36;
const MAX_TOOL_RESULT_CHARS = 30_000;

export type AnvilLoopEvent =
  | { type: 'workspace'; status: RunnerWorkspaceStatus }
  | { type: 'model'; iteration: number; model: string; tier: string; reason: string }
  | { type: 'text_delta'; iteration: number; text: string }
  | { type: 'assistant_text'; iteration: number; text: string }
  | { type: 'tool_call'; name: string; id: string; input: Record<string, unknown> }
  | { type: 'tool_result'; name: string; id: string; output: string }
  | { type: 'todos'; todos: AnvilTodo[] }
  | { type: 'checkpoint'; messageId: string; checkpoint: string }
  | { type: 'stopped' }
  | { type: 'done'; messageId: string };

export async function runAnvilAgentLoop(opts: {
  sessionId: string;
  userMessage: string;
  userId: string;
  modelSelection?: string;
  /** Convidados (não owners): sem run_command. Default true (compat). */
  isOwner?: boolean;
  onEvent?: (ev: AnvilLoopEvent) => void;
}) {
  const isOwner = opts.isOwner !== false;
  const session = await prisma.labAnvilSession.findUnique({
    where: { id: opts.sessionId },
    include: {
      project: { include: { agent: true, deployTargets: true } },
      messages: { orderBy: { createdAt: 'asc' }, take: 200 },
    },
  });
  if (!session) throw new Error('Sessão não encontrada');
  if (session.status !== 'open') throw new Error('Sessão fechada');

  const project = session.project as LabAnvilProjectContext & {
    agent: { id: string; systemPromptExtra: string | null } | null;
    deployTargets: Array<{ kind: string; label: string; isDefault: boolean }>;
    repoPath: string | null;
    relation: string;
  };

  const policy = checkProjectPolicy(project, opts.userMessage);

  const userRow = await prisma.labAnvilMessage.create({
    data: { sessionId: session.id, role: 'user', content: opts.userMessage },
  });

  if (!policy.ok) {
    const content =
      `⛔ Política ANVIL bloqueou este pedido.\n\n` +
      policy.blockedReasons.map((r) => `• ${r}`).join('\n');
    const msg = await prisma.labAnvilMessage.create({
      data: {
        sessionId: session.id,
        role: 'assistant',
        content,
        metaJson: { blockedReasons: policy.blockedReasons, policyWarnings: policy.warnings },
      },
    });
    return { message: msg, blocked: true as const };
  }

  if (!hasLlmApiKey()) {
    const msg = await prisma.labAnvilMessage.create({
      data: {
        sessionId: session.id,
        role: 'assistant',
        content: 'Chave LLM não configurada.',
        metaJson: { policyWarnings: policy.warnings },
      },
    });
    return { message: msg, blocked: false as const };
  }

  if (project.agent) {
    await prisma.labAnvilAgent.update({
      where: { id: project.agent.id },
      data: { status: 'running', lastRunAt: new Date() },
    });
  }

  const runner = usesRunnerWorkspace(project);
  let workspace: RunnerWorkspaceStatus | null = null;
  const abort = beginAgentTurn(session.id);

  try {
    let userContentForModel = opts.userMessage;
    if (runner) {
      workspace = await ensureSessionWorkspace(session.id, project);
      opts.onEvent?.({ type: 'workspace', status: workspace });
      // Checkpoint antes do turno: «Desfazer» repõe o workspace a este estado.
      try {
        const cp = await workspaceAction<{ checkpoint: string }>(session.id, 'checkpoint', {
          label: opts.userMessage.slice(0, 120),
        });
        await prisma.labAnvilMessage.update({
          where: { id: userRow.id },
          data: { metaJson: { checkpoint: cp.checkpoint } as Prisma.InputJsonValue },
        });
        opts.onEvent?.({ type: 'checkpoint', messageId: userRow.id, checkpoint: cp.checkpoint });
      } catch {
        /* checkpoint é best-effort (runner antigo) */
      }
      userContentForModel += buildMentionContext(await readMentionedFiles(session.id, opts.userMessage));
    }

    const preview = runner && isPreviewEnabled();
    const system = runner
      ? buildAnvilRunnerSystemPrompt(project, project.agent?.systemPromptExtra, workspace, { preview, isOwner })
      : buildAnvilToolSystemPrompt(project, project.agent?.systemPromptExtra);
    const tools = scopeToolsForRole(
      runner
        ? [...ANVIL_RUNNER_TOOLS, ...(preview ? ANVIL_PREVIEW_TOOLS : []), ANVIL_TODO_TOOL]
        : [...ANVIL_AGENT_TOOLS, ANVIL_TODO_TOOL],
      isOwner,
    );
    const maxIterations = runner ? MAX_TOOL_ITERATIONS_RUNNER : MAX_TOOL_ITERATIONS_FILES;
    const anthropicMessages: LlmAnthropicTurnMessage[] = buildHistoryMessages(
      session.messages,
      userContentForModel,
    );

    const toolCtx = {
      projectId: project.id,
      userId: opts.userId,
      workspaceKind: project.workspaceKind,
      repoPath: project.repoPath,
      sessionId: session.id,
      runner,
      signal: abort.signal,
    };

    const toolLog: Array<{ name: string; id: string; input: unknown; outputPreview: string }> = [];
    let finalText = '';
    const writtenPaths: string[] = [];
    const modelTurns: Array<{
      iteration: number;
      model: string;
      auto: boolean;
      tier: string;
      reason: string;
      estimatedUsd?: number;
    }> = [];
    let verifyFailedRecently = false;
    let writeSinceLastVerifyOk = 0;
    let hitIterationCap = true;
    let stopped = false;

    for (let iter = 0; iter < maxIterations; iter++) {
      if (abort.signal.aborted) {
        stopped = true;
        break;
      }
      const recentTools = toolLog.slice(-6).map((t) => t.name);
      const picked = pickAnvilModelForTurn({
        userMessage: opts.userMessage,
        iteration: iter,
        modelSelection: opts.modelSelection,
        recentToolNames: recentTools,
        verifyFailedRecently,
        writeAttemptsWithoutVerifyOk: writeSinceLastVerifyOk,
      });
      opts.onEvent?.({
        type: 'model',
        iteration: iter,
        model: picked.model,
        tier: picked.tier,
        reason: picked.reason,
      });

      compactOldToolResults(anthropicMessages);
      let turn: Awaited<ReturnType<typeof llmStreamToolTurn>>;
      let streamed = '';
      try {
        turn = await llmStreamToolTurn({
          systemInstruction: system,
          messages: anthropicMessages,
          tools,
          maxOutputTokens: picked.tier === 'fast' ? 8000 : 16000,
          temperature: 0.2,
          model: picked.model,
          timeoutMs: 240_000,
          signal: abort.signal,
          onTextDelta: (text) => {
            streamed += text;
            opts.onEvent?.({ type: 'text_delta', iteration: iter, text });
          },
        });
      } catch (e) {
        if (abort.signal.aborted) {
          stopped = true;
          if (streamed.trim()) finalText += (finalText ? '\n\n' : '') + streamed.trim();
          break;
        }
        throw e;
      }

      modelTurns.push({
        iteration: iter,
        model: turn.model,
        auto: picked.auto,
        tier: picked.tier,
        reason: picked.reason,
        estimatedUsd: turn.usage?.estimatedCostUsd,
      });
      verifyFailedRecently = false;

      if (turn.text.trim()) {
        finalText += (finalText ? '\n\n' : '') + turn.text.trim();
        opts.onEvent?.({ type: 'assistant_text', iteration: iter, text: turn.text });
      }

      if (turn.toolUses.length === 0 || turn.stopReason !== 'tool_use') {
        hitIterationCap = false;
        break;
      }

      anthropicMessages.push({ role: 'assistant', content: turn.contentBlocks });

      const toolResultBlocks: Array<Record<string, unknown>> = [];
      for (const tu of turn.toolUses) {
        if (abort.signal.aborted) {
          stopped = true;
          break;
        }
        opts.onEvent?.({ type: 'tool_call', name: tu.name, id: tu.id, input: tu.input });
        const output = await executeAnvilTool(toolCtx, tu.name, tu.input);
        opts.onEvent?.({ type: 'tool_result', name: tu.name, id: tu.id, output: output.slice(0, 6000) });
        const todos = tu.name === 'todo_write' ? normalizeTodos(tu.input) : null;
        if (todos) opts.onEvent?.({ type: 'todos', todos });
        const isError = /^\{"error":/.test(output);
        toolResultBlocks.push({
          type: 'tool_result',
          tool_use_id: tu.id,
          content: output.length > MAX_TOOL_RESULT_CHARS
            ? `${output.slice(0, MAX_TOOL_RESULT_CHARS)}\n…[truncated ${output.length - MAX_TOOL_RESULT_CHARS} chars]`
            : output,
          ...(isError ? { is_error: true } : {}),
        });
        toolLog.push({
          name: tu.name,
          id: tu.id,
          input: tu.input,
          outputPreview: output.slice(0, 500),
        });

        await prisma.labAnvilMessage.create({
          data: {
            sessionId: session.id,
            role: 'tool',
            content: `[${tu.name}] ${output.slice(0, 2000)}`,
            metaJson: {
              toolName: tu.name,
              toolUseId: tu.id,
              toolInput: todos ? {} : compactToolInput(tu.input),
              isError,
              ...(todos ? { todos } : {}),
            } as Prisma.InputJsonValue,
          },
        });

        if (ANVIL_WRITE_TOOL_NAMES.has(tu.name) && typeof tu.input.path === 'string' && !isError) {
          writeSinceLastVerifyOk += 1;
          if (!writtenPaths.includes(tu.input.path)) writtenPaths.push(tu.input.path);
        }
        if (tu.name === 'run_verify') {
          const failed =
            /"ok"\s*:\s*false/i.test(output) ||
            /\bFAIL\b/.test(output) ||
            /error TS\d+/.test(output);
          if (failed && !/"pending"\s*:\s*true/.test(output)) {
            verifyFailedRecently = true;
          } else if (/"ok"\s*:\s*true/i.test(output)) {
            writeSinceLastVerifyOk = 0;
          }
        }
      }

      if (stopped) break;
      anthropicMessages.push({ role: 'user', content: toolResultBlocks });
    }

    if (stopped) {
      hitIterationCap = false;
      opts.onEvent?.({ type: 'stopped' });
      finalText +=
        (finalText ? '\n\n' : '') +
        '⏹ Parado pelo utilizador. O que já foi feito está guardado no workspace — escreve o próximo passo para continuar.';
    }
    if (hitIterationCap) {
      finalText +=
        (finalText ? '\n\n' : '') +
        `⏸ Limite de ${maxIterations} passos atingido nesta volta. Escreve "continua" para seguir — o trabalho está guardado no workspace.`;
    }
    if (!finalText.trim()) {
      finalText =
        toolLog.length > 0
          ? 'Concluí as acções pedidas (ver ferramentas acima). Indica o próximo passo ou corre Test → Verify.'
          : 'Sem resposta de texto do modelo.';
    }

    if (runner) {
      try {
        workspace = await workspaceAction<RunnerWorkspaceStatus>(session.id, 'status');
        opts.onEvent?.({ type: 'workspace', status: workspace });
      } catch {
        /* status is best-effort */
      }
    }

    const msg = await prisma.labAnvilMessage.create({
      data: {
        sessionId: session.id,
        role: 'assistant',
        content: finalText,
        metaJson: {
          policyWarnings: policy.warnings,
          toolTurns: toolLog.length,
          toolsUsed: [...new Set(toolLog.map((t) => t.name))],
          writtenPaths,
          engine: runner ? 'anvil-runner-v1' : 'anvil-tool-loop-v1',
          ...(stopped ? { stoppedByUser: true } : {}),
          modelSelection: opts.modelSelection || 'auto',
          modelRouting: modelTurns,
          estimatedUsd: modelTurns.reduce((s, m) => s + (m.estimatedUsd || 0), 0) || undefined,
          ...(workspace
            ? {
                workspace: {
                  branch: workspace.branch,
                  head: workspace.head,
                  changedFiles: workspace.changedFiles.length,
                },
              }
            : {}),
        },
      },
    });

    if (!session.title) {
      await prisma.labAnvilSession.update({
        where: { id: session.id },
        data: { title: opts.userMessage.slice(0, 80) },
      });
    }

    if (project.agent) {
      await prisma.labAnvilAgent.update({
        where: { id: project.agent.id },
        data: { status: 'idle', lastRunAt: new Date() },
      });
    }

    opts.onEvent?.({ type: 'done', messageId: msg.id });
    return { message: msg, blocked: false as const };
  } catch (e) {
    if (project.agent) {
      await prisma.labAnvilAgent.update({
        where: { id: project.agent.id },
        data: { status: 'error' },
      });
    }
    throw e;
  } finally {
    endAgentTurn(session.id, abort);
  }
}

/** Lê os ficheiros @mencionados no workspace (até 4 × 400 linhas) para anexar ao pedido. */
async function readMentionedFiles(sessionId: string, text: string): Promise<MentionedFile[]> {
  const paths = extractMentions(text).slice(0, MAX_MENTIONED_FILES);
  return Promise.all(
    paths.map(async (p) => {
      try {
        const r = await workspaceAction<{ path: string; totalLines: number; content: string }>(
          sessionId,
          'read',
          { path: p, limit: MENTION_MAX_LINES },
          20_000,
        );
        return { path: r.path, content: r.content, totalLines: r.totalLines };
      } catch (e) {
        return { path: p, error: e instanceof Error ? e.message.slice(0, 200) : 'unreadable' };
      }
    }),
  );
}

/** Guarda input das tools sem conteúdos enormes (write_file content). */
function compactToolInput(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    out[k] = typeof v === 'string' && v.length > 600 ? `${v.slice(0, 600)}…(${v.length} chars)` : v;
  }
  return out;
}
