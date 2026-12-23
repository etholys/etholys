export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { ensureSessionWorkspace, usesRunnerWorkspace } from '@/lib/lab-anvil/runner/workspace';
import {
  RunnerError,
  workspaceAction,
  type RunnerDiffResult,
  type RunnerExecResult,
  type RunnerWorkspaceStatus,
} from '@/lib/lab-anvil/runner/client';
import { longJsonResponse } from '@/lib/lab-anvil/long-response';
import { isAgentTurnRunning } from '@/lib/lab-anvil/agent/abort-registry';
import { mentionQuery, rankMentionCandidates } from '@/lib/lab-anvil/agent/mentions';

type Ctx = { params: Promise<{ id: string }> };

async function load(ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) return { error: NextResponse.json({ error: 'Acesso restrito' }, { status: 403 }) };
  const { id } = await ctx.params;
  const session = await prisma.labAnvilSession.findUnique({
    where: { id },
    select: {
      id: true,
      projectId: true,
      project: { select: { workspaceKind: true, relation: true, repoUrl: true, defaultBranch: true } },
    },
  });
  if (!session) return { error: NextResponse.json({ error: 'Sessão não encontrada' }, { status: 404 }) };
  if (!(await canAccessProject(access, session.projectId))) {
    return { error: NextResponse.json({ error: 'Sem acesso' }, { status: 403 }) };
  }
  return { access, session };
}

function fail(e: unknown) {
  const status = e instanceof RunnerError ? (e.status >= 400 && e.status < 600 ? e.status : 502) : 500;
  return NextResponse.json({ error: e instanceof Error ? e.message : 'Erro no workspace' }, { status });
}

/** GET — garante o clone da sessão e devolve branch / ficheiros alterados / deps. */
export async function GET(_req: Request, ctx: Ctx) {
  const r = await load(ctx);
  if ('error' in r) return r.error;
  if (!usesRunnerWorkspace(r.session.project)) {
    return NextResponse.json({ enabled: false });
  }
  try {
    const status = await ensureSessionWorkspace(r.session.id, r.session.project);
    return NextResponse.json({ enabled: true, isOwner: r.access.isOwner, status });
  } catch (e) {
    return fail(e);
  }
}

/**
 * POST — { action: 'diff', path? } | { action: 'exec', command, cwd?, timeoutSec? } (owners)
 *      | { action: 'restore', checkpoint } (desfaz até ao início de um turno do agente)
 *      | { action: 'files', q } (autocomplete @ficheiro no chat)
 */
export async function POST(req: Request, ctx: Ctx) {
  const r = await load(ctx);
  if ('error' in r) return r.error;
  if (!usesRunnerWorkspace(r.session.project)) {
    return NextResponse.json({ error: 'Workspace runner não activo neste projeto' }, { status: 400 });
  }
  const body = await req.json().catch(() => ({}));
  const sessionId = r.session.id;
  const project = r.session.project;

  if (body.action === 'files') {
    const q = mentionQuery(body.q);
    if (!q) return NextResponse.json({ files: [] });
    try {
      const out = await workspaceAction<{ files: string[] }>(sessionId, 'glob', { pattern: `**/*${q}*` }, 20_000);
      return NextResponse.json({ files: rankMentionCandidates(out.files, q).slice(0, 20) });
    } catch (e) {
      return fail(e);
    }
  }

  if (body.action === 'exec') {
    if (!r.access.isOwner) {
      return NextResponse.json({ error: 'Terminal só para owners' }, { status: 403 });
    }
    const command = String(body.command || '').trim();
    if (!command) return NextResponse.json({ error: 'command vazio' }, { status: 400 });
    const timeoutSec = Math.min(900, Math.max(1, Number(body.timeoutSec) || 120));
    return longJsonResponse(req, async () => {
      try {
        await ensureSessionWorkspace(sessionId, project);
        const result = await workspaceAction<RunnerExecResult>(
          sessionId,
          'exec',
          { command, cwd: typeof body.cwd === 'string' ? body.cwd : undefined, timeoutMs: timeoutSec * 1000 },
          timeoutSec * 1000 + 30_000,
        );
        return { status: 200, body: { result } };
      } catch (e) {
        const res = fail(e);
        return { status: res.status, body: await res.json() };
      }
    });
  }

  try {
    await ensureSessionWorkspace(sessionId, project);
    if (body.action === 'diff') {
      const diff = await workspaceAction<RunnerDiffResult>(sessionId, 'diff', {
        path: typeof body.path === 'string' && body.path ? body.path : undefined,
        maxBytes: 300_000,
      });
      return NextResponse.json({ diff });
    }
    if (body.action === 'restore') {
      if (isAgentTurnRunning(sessionId)) {
        return NextResponse.json({ error: 'O agente está a trabalhar — pára-o antes de desfazer.' }, { status: 409 });
      }
      const checkpoint = String(body.checkpoint || '');
      const result = await workspaceAction<{ restored: string; previous: string } & RunnerWorkspaceStatus>(
        sessionId,
        'restore',
        { checkpoint },
      );
      await prisma.labAnvilMessage.create({
        data: {
          sessionId,
          role: 'tool',
          content: `[undo] workspace reposto ao checkpoint ${checkpoint.slice(0, 10)} (estado anterior guardado em ${result.previous.slice(0, 10)})`,
          metaJson: { toolName: 'undo', checkpoint, previous: result.previous, byUserId: r.access.userId },
        },
      });
      return NextResponse.json({ status: result, previous: result.previous });
    }
    return NextResponse.json({ error: 'action inválida' }, { status: 400 });
  } catch (e) {
    return fail(e);
  }
}
