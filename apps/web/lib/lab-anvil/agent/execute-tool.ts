import { prisma } from '@/lib/prisma';
import {
  listProjectFiles,
  readProjectFile,
  writeProjectFile,
} from '../sandbox-fs';
import { runProjectVerify, runWorkspaceVerify } from '../safety/verify';
import type { VerifyOutcome } from '../safety/verify';
import { workspaceAction as rawWorkspaceAction, RunnerError } from '../runner/client';
import { normalizeTodos } from './tool-definitions';
import {
  fetchSessionPreview,
  previewStatus,
  previewViewForSession,
  startSessionPreview,
} from '../preview-live/client';

export type ToolExecutionContext = {
  projectId: string;
  userId: string;
  workspaceKind: string;
  repoPath: string | null;
  /** Sessão ANVIL — workspace do runner quando `runner=true`. */
  sessionId?: string;
  runner?: boolean;
  /** Stop: aborta o pedido ao runner (que mata o comando em curso). */
  signal?: AbortSignal;
};

const MAX_GREP_RESULTS = 40;
const MAX_READ_LINES = 450;

function underRepoPrefix(path: string, prefix: string | null): boolean {
  const p = (prefix || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!p || p === '.') return true;
  return path === p || path.startsWith(`${p}/`);
}

export async function executeAnvilTool(
  ctx: ToolExecutionContext,
  name: string,
  input: Record<string, unknown>,
): Promise<string> {
  if (name === 'todo_write') {
    const todos = normalizeTodos(input);
    return JSON.stringify({ ok: true, todos: todos.length });
  }
  if (ctx.runner && ctx.sessionId) {
    return executeRunnerTool(ctx, name, input);
  }
  switch (name) {
    case 'grep_search':
      return grepSearch(ctx, input);
    case 'read_file':
      return readFileTool(ctx, input);
    case 'write_file':
      return writeFileTool(ctx, input);
    case 'list_dir':
      return listDirTool(ctx, input);
    case 'run_verify':
      return runVerifyTool(ctx, input);
    case 'get_workspace_status':
      return workspaceStatus(ctx);
    default:
      return JSON.stringify({ error: `Tool desconhecida: ${name}` });
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

/** Tools sobre o clone git do anvil-runner (workspace = sessão). */
async function executeRunnerTool(
  ctx: ToolExecutionContext,
  name: string,
  input: Record<string, unknown>,
): Promise<string> {
  const ws = ctx.sessionId as string;
  const workspaceAction = <T>(id: string, action: string, body: Record<string, unknown> = {}, timeoutMs?: number) =>
    rawWorkspaceAction<T>(id, action, body, timeoutMs, ctx.signal);
  try {
    switch (name) {
      case 'read_file': {
        const r = await workspaceAction<{ path: string; totalLines: number; content: string }>(ws, 'read', {
          path: input.path,
          offset: input.offset,
          limit: input.limit,
        });
        return `${r.path} (${r.totalLines} lines)\n${r.content}`;
      }
      case 'edit_file':
        return JSON.stringify(
          await workspaceAction(ws, 'edit', {
            path: input.path,
            old_string: input.old_string,
            new_string: input.new_string,
            replace_all: input.replace_all === true,
          }),
        );
      case 'write_file':
        return JSON.stringify(await workspaceAction(ws, 'write', { path: input.path, content: input.content }));
      case 'delete_file':
        return JSON.stringify(await workspaceAction(ws, 'delete', { path: input.path }));
      case 'list_dir': {
        const r = await workspaceAction<{ path: string; entries: string[]; truncated: boolean }>(ws, 'list', {
          path: str(input.path) || str(input.path_prefix) || '.',
          depth: input.depth,
        });
        return `${r.path}/\n${r.entries.join('\n')}${r.truncated ? '\n…(truncated)' : ''}`;
      }
      case 'glob': {
        const r = await workspaceAction<{ files: string[]; total: number; truncated: boolean }>(ws, 'glob', {
          pattern: input.pattern,
          path: str(input.path),
        });
        return r.total === 0
          ? 'No files matched.'
          : `${r.files.join('\n')}${r.truncated ? `\n…(${r.total} total, truncated)` : ''}`;
      }
      case 'grep':
      case 'grep_search': {
        const r = await workspaceAction<{ matches: string; totalLines: number; truncated: boolean }>(ws, 'grep', {
          pattern: input.pattern,
          path: str(input.path) || str(input.path_prefix),
          glob: str(input.glob),
          case_insensitive: input.case_insensitive === true,
          context: input.context,
          files_only: input.files_only === true,
          max_results: input.max_results,
        });
        return r.totalLines === 0
          ? 'No matches.'
          : `${r.matches}${r.truncated ? `\n…(${r.totalLines} lines total, truncated)` : ''}`;
      }
      case 'run_command': {
        const timeoutSec = Math.min(900, Math.max(1, Number(input.timeout_seconds) || 120));
        const r = await workspaceAction<{
          exitCode: number;
          timedOut: boolean;
          cancelled?: boolean;
          durationMs: number;
          output: string;
        }>(ws, 'exec', { command: input.command, cwd: str(input.cwd), timeoutMs: timeoutSec * 1000 }, timeoutSec * 1000 + 30_000);
        return `exit=${r.exitCode}${r.timedOut ? ' (TIMEOUT)' : ''}${r.cancelled ? ' (CANCELLED)' : ''} ${Math.round(r.durationMs / 100) / 10}s\n${r.output || '(no output)'}`;
      }
      case 'git_diff': {
        const r = await workspaceAction<{ stat: string; patch: string; truncated: boolean }>(ws, 'diff', {
          path: str(input.path),
          statOnly: input.stat_only === true,
          maxBytes: 60_000,
        });
        return `${r.stat || '(no changes)'}\n${r.patch}${r.truncated ? '\n…(diff truncated)' : ''}`;
      }
      case 'run_verify': {
        const outcome = await runWorkspaceVerify({ projectId: ctx.projectId, sessionId: ws, signal: ctx.signal });
        return JSON.stringify({ ok: outcome.ok, pending: outcome.pending === true, log: outcome.log });
      }
      case 'get_workspace_status':
        return JSON.stringify(await workspaceAction(ws, 'status'));
      case 'start_preview': {
        const out = await startSessionPreview(ws, {
          restart: input.restart === true,
          mode: input.mode === 'dev' ? 'dev' : 'build',
        });
        if (out.depsPending) {
          return JSON.stringify({
            phase: 'waiting_deps',
            note: `Dependencies are ${out.depsPending} (npm ci, first time ~3-8 min). Call start_preview again later.`,
          });
        }
        const v = previewViewForSession(out.status!, ws);
        return JSON.stringify({ phase: v.phase, mode: v.mode, build: v.build, error: v.error, logTail: v.logTail.slice(-1500) });
      }
      case 'preview_status': {
        const v = previewViewForSession(await previewStatus(), ws);
        return JSON.stringify({
          phase: v.phase,
          mode: v.mode,
          build: v.build,
          lastBuild: v.metrics,
          otherSessionActive: v.otherSessionActive,
          stopReason: v.stopReason,
          error: v.error,
          errors: v.errors,
          logTail: v.logTail.slice(-3000),
        });
      }
      case 'preview_fetch': {
        const r = await fetchSessionPreview(ws, String(input.path || '/'), { anonymous: input.anonymous === true });
        return JSON.stringify(r);
      }
      default:
        return JSON.stringify({ error: `Tool desconhecida: ${name}` });
    }
  } catch (e) {
    const status = e instanceof RunnerError ? e.status : 0;
    return JSON.stringify({ error: e instanceof Error ? e.message : String(e), status });
  }
}

async function grepSearch(ctx: ToolExecutionContext, input: Record<string, unknown>): Promise<string> {
  const pattern = String(input.pattern || '');
  if (!pattern) return JSON.stringify({ error: 'pattern obrigatório' });
  let re: RegExp;
  try {
    re = new RegExp(pattern, 'i');
  } catch (e) {
    return JSON.stringify({ error: `regex inválida: ${e instanceof Error ? e.message : pattern}` });
  }
  const prefix = typeof input.path_prefix === 'string' ? input.path_prefix : '';
  const maxResults = Math.min(
    MAX_GREP_RESULTS,
    Math.max(1, Number(input.max_results) || 25),
  );

  const files = await prisma.labAnvilFile.findMany({
    where: { projectId: ctx.projectId },
    select: { path: true, contentText: true },
  });

  const matches: Array<{ path: string; line: number; excerpt: string }> = [];
  for (const f of files) {
    if (prefix && !f.path.startsWith(prefix.replace(/^\//, ''))) continue;
    if (!underRepoPrefix(f.path, ctx.repoPath)) continue;
    const text = f.contentText || '';
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      matches.push({
        path: f.path,
        line: i + 1,
        excerpt: lines[i].trim().slice(0, 240),
      });
      if (matches.length >= maxResults) break;
    }
    if (matches.length >= maxResults) break;
  }
  return JSON.stringify({ matches, total: matches.length, capped: matches.length >= maxResults });
}

async function readFileTool(ctx: ToolExecutionContext, input: Record<string, unknown>): Promise<string> {
  const path = String(input.path || '');
  if (!path) return JSON.stringify({ error: 'path obrigatório' });
  const file = await readProjectFile(ctx.projectId, path);
  if (!file) return JSON.stringify({ error: 'ficheiro não encontrado', path });
  if (!underRepoPrefix(file.path, ctx.repoPath)) {
    return JSON.stringify({ error: 'path fora de repoPath', path: file.path });
  }
  const offset = Math.max(1, Number(input.offset) || 1);
  const limit = Math.min(MAX_READ_LINES, Math.max(1, Number(input.limit) || 400));
  const lines = (file.contentText || '').split('\n');
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  return JSON.stringify({
    path: file.path,
    offset,
    limit,
    totalLines: lines.length,
    content: slice.map((l, i) => `${offset + i}|${l}`).join('\n'),
  });
}

async function writeFileTool(ctx: ToolExecutionContext, input: Record<string, unknown>): Promise<string> {
  const path = String(input.path || '');
  const content = String(input.content ?? '');
  if (!path) return JSON.stringify({ error: 'path obrigatório' });
  if (!underRepoPrefix(path, ctx.repoPath) && ctx.repoPath) {
    return JSON.stringify({ error: 'path fora de repoPath do projeto', repoPath: ctx.repoPath });
  }
  try {
    const saved = await writeProjectFile({
      projectId: ctx.projectId,
      path,
      content,
      updatedById: ctx.userId,
    });
    return JSON.stringify({
      ok: true,
      path: saved.path,
      size: saved.size,
      sha256: saved.sha256,
    });
  } catch (e) {
    return JSON.stringify({
      error: e instanceof Error ? e.message : 'write failed',
      path,
    });
  }
}

async function listDirTool(ctx: ToolExecutionContext, input: Record<string, unknown>): Promise<string> {
  const prefix = typeof input.path_prefix === 'string' ? input.path_prefix.replace(/^\//, '') : '';
  const limit = Math.min(400, Math.max(1, Number(input.limit) || 200));
  const all = await listProjectFiles(ctx.projectId);
  let paths = all.map((f) => f.path);
  if (prefix) paths = paths.filter((p) => p.startsWith(prefix));
  if (ctx.repoPath) paths = paths.filter((p) => underRepoPrefix(p, ctx.repoPath));
  paths = paths.slice(0, limit);
  return JSON.stringify({ paths, total: paths.length });
}

async function runVerifyTool(
  ctx: ToolExecutionContext,
  input: Record<string, unknown>,
): Promise<string> {
  const scope = input.scope === 'lint' ? 'lint' : 'typecheck';
  const outcome: VerifyOutcome = await runProjectVerify({
    projectId: ctx.projectId,
    scope,
  });
  return JSON.stringify(outcome);
}

async function workspaceStatus(ctx: ToolExecutionContext): Promise<string> {
  const project = await prisma.labAnvilProject.findUnique({
    where: { id: ctx.projectId },
    include: { agent: { select: { memoryJson: true, status: true } }, deployTargets: true },
  });
  if (!project) return JSON.stringify({ error: 'projeto não encontrado' });
  const files = await listProjectFiles(ctx.projectId);
  const memory =
    project.agent?.memoryJson && typeof project.agent.memoryJson === 'object'
      ? project.agent.memoryJson
      : {};
  return JSON.stringify({
    slug: project.slug,
    workspaceKind: project.workspaceKind,
    repoUrl: project.repoUrl,
    repoPath: project.repoPath,
    defaultBranch: project.defaultBranch,
    fileCount: files.length,
    deployTargets: project.deployTargets.map((t) => ({
      kind: t.kind,
      label: t.label,
      isDefault: t.isDefault,
    })),
    agentStatus: project.agent?.status,
    memory,
  });
}