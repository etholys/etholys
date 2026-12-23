export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAnvilAccess, canAccessProject } from '@/lib/lab-anvil/access';
import { evaluatePublishGate } from '@/lib/lab-anvil/safety/publish-gate';
import {
  openPullRequestFromProject,
  triggerContaboDeploy,
} from '@/lib/lab-anvil/git-sync';
import { usesRunnerWorkspace } from '@/lib/lab-anvil/runner/workspace';
import { evaluateWorkspaceGate, publishSessionWorkspace } from '@/lib/lab-anvil/runner/publish';
import { longJsonResponse } from '@/lib/lab-anvil/long-response';

type Ctx = { params: Promise<{ id: string }> };

function lastVerifyOk(memory: unknown): boolean {
  if (!memory || typeof memory !== 'object' || Array.isArray(memory)) return false;
  const lv = (memory as { lastVerify?: { ok?: boolean } }).lastVerify;
  return lv?.ok === true;
}

async function runnerSessionFor(projectId: string, sessionId: string | null | undefined) {
  if (!sessionId) return null;
  const session = await prisma.labAnvilSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      projectId: true,
      project: { select: { workspaceKind: true, relation: true, repoUrl: true, defaultBranch: true } },
    },
  });
  if (!session || session.projectId !== projectId) return null;
  return usesRunnerWorkspace(session.project) ? session : null;
}

/** GET — estado do gate (sem side effects). `?sessionId=` usa o diff real do workspace. */
export async function GET(req: Request, ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) {
    return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 });
  }
  const { id: projectId } = await ctx.params;
  if (!(await canAccessProject(access, projectId))) {
    return NextResponse.json({ error: 'Sem acesso' }, { status: 403 });
  }

  const agent = await prisma.labAnvilAgent.findUnique({
    where: { projectId },
    select: { memoryJson: true },
  });
  const lastVerify = (agent?.memoryJson as { lastVerify?: unknown })?.lastVerify;

  const sessionId = new URL(req.url).searchParams.get('sessionId');
  const runnerSession = await runnerSessionFor(projectId, sessionId).catch(() => null);
  if (runnerSession) {
    try {
      const { gate, status } = await evaluateWorkspaceGate({
        projectId,
        sessionId: runnerSession.id,
        isOwner: access.isOwner,
      });
      return NextResponse.json({ gate, lastVerify, workspace: status, mode: 'workspace' });
    } catch (e) {
      return NextResponse.json(
        { error: e instanceof Error ? e.message : 'Workspace indisponível', lastVerify, mode: 'workspace' },
        { status: 502 },
      );
    }
  }

  const gate = await evaluatePublishGate({
    projectId,
    isOwner: access.isOwner,
    verifyPassed: lastVerifyOk(agent?.memoryJson),
    verifyOverridden: false,
    shipIncludesMigrations: false,
  });

  return NextResponse.json({ gate, lastVerify, mode: 'files' });
}

/**
 * POST — publish com gates.
 * Workspace (body.sessionId): commit → merge base → push anvil/<sessão> → PR → merge? → ship?
 *   Body: { sessionId, merge?, ship?, verifyOverride?, allowMigrations?, title?, body? }
 * Legado (LabAnvilFile): { skipPr?, skipShip?, verifyOverride?, allowMigrations?, title?, body?, branchName? }
 */
export async function POST(req: Request, ctx: Ctx) {
  const access = await requireAnvilAccess();
  if (!access?.hasAccess) {
    return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 });
  }
  if (!access.isOwner) {
    return NextResponse.json({ error: 'Só owners podem publicar' }, { status: 403 });
  }

  const { id: projectId } = await ctx.params;
  if (!(await canAccessProject(access, projectId))) {
    return NextResponse.json({ error: 'Sem acesso' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const verifyOverride = body.verifyOverride === true;
  const allowMigrations = body.allowMigrations === true;

  const runnerSession = await runnerSessionFor(
    projectId,
    typeof body.sessionId === 'string' ? body.sessionId : null,
  );
  if (runnerSession) {
    // Pode correr verify + merge + push + PR (minutos): SSE com pings quando o browser o pede.
    return longJsonResponse(req, async () => {
      try {
        const result = await publishSessionWorkspace({
          projectId,
          sessionId: runnerSession.id,
          isOwner: access.isOwner,
          authorName: access.email.split('@')[0] || 'anvil',
          authorEmail: access.email,
          title: typeof body.title === 'string' ? body.title : undefined,
          body: typeof body.body === 'string' ? body.body : undefined,
          verifyOverride,
          allowMigrations,
          merge: body.merge === true,
          ship: body.ship === true,
        });
        if (!result.ok) {
          return { status: 400, body: { error: 'error' in result ? result.error : 'Publish bloqueado', ...result } };
        }
        return { status: 200, body: result };
      } catch (e) {
        return { status: 400, body: { error: e instanceof Error ? e.message : 'Erro no publish' } };
      }
    });
  }

  const skipPr = body.skipPr === true;
  const skipShip = body.skipShip === true;

  const agent = await prisma.labAnvilAgent.findUnique({
    where: { projectId },
    select: { memoryJson: true },
  });

  const gate = await evaluatePublishGate({
    projectId,
    isOwner: access.isOwner,
    verifyPassed: lastVerifyOk(agent?.memoryJson),
    verifyOverridden: verifyOverride,
    shipIncludesMigrations: allowMigrations,
  });

  if (!gate.ok) {
    return NextResponse.json({ error: 'Publish bloqueado', gate }, { status: 400 });
  }

  try {
    let pr: Awaited<ReturnType<typeof openPullRequestFromProject>> | null = null;
    if (!skipPr) {
      pr = await openPullRequestFromProject({
        projectId,
        title: typeof body.title === 'string' ? body.title : undefined,
        body: typeof body.body === 'string' ? body.body : undefined,
        branchName: typeof body.branchName === 'string' ? body.branchName : undefined,
        authorName: access.email.split('@')[0] || 'anvil',
        authorEmail: access.email,
      });
    }

    let deploy: Awaited<ReturnType<typeof triggerContaboDeploy>> | null = null;
    if (!skipShip) {
      deploy = await triggerContaboDeploy({
        projectId,
        prUrl: pr?.prUrl,
        branch: typeof body.branch === 'string' ? body.branch : pr?.branch || 'main',
        note: gate.snapshotNote,
        allowMigrations,
      });
    }

    return NextResponse.json({ gate, pr, deploy });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Erro no publish' },
      { status: 400 },
    );
  }
}
