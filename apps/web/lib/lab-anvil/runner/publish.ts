import { prisma } from '@/lib/prisma';
import {
  createPullRequest,
  findOpenPullRequest,
  mergePullRequest,
  parseGithubRepoUrl,
} from '../github';
import { assertGitWorkspace, mergeAgentMemory, triggerContaboDeploy } from '../git-sync';
import { evaluatePublishGateFromFiles, type PublishGateResult } from '../safety/publish-gate';
import { readLastVerify, runWorkspaceVerify, type VerifyOutcome } from '../safety/verify';
import { workspaceAction, type RunnerWorkspaceStatus } from './client';
import { projectRepoUrl } from './workspace';

export type WorkspaceGateResult = {
  gate: PublishGateResult;
  status: RunnerWorkspaceStatus;
  verifyMatchesTree: boolean;
};

/** Gate sobre o diff real do workspace (branch da sessão vs base). */
export async function evaluateWorkspaceGate(opts: {
  projectId: string;
  sessionId: string;
  isOwner: boolean;
  verifyOverride?: boolean;
  allowMigrations?: boolean;
}): Promise<WorkspaceGateResult> {
  const status = await workspaceAction<RunnerWorkspaceStatus>(opts.sessionId, 'status');
  const agent = await prisma.labAnvilAgent.findUnique({
    where: { projectId: opts.projectId },
    select: { memoryJson: true },
  });
  const lv = readLastVerify(agent?.memoryJson);
  const verifyMatchesTree = !!lv?.ok && lv.sessionId === opts.sessionId && lv.tree === status.tree;
  const gate = evaluatePublishGateFromFiles(
    status.changedFiles.map((f) => ({ path: f.path, updatedById: 'anvil' })),
    {
      isOwner: opts.isOwner,
      verifyPassed: verifyMatchesTree,
      verifyOverridden: opts.verifyOverride === true,
      shipIncludesMigrations: opts.allowMigrations === true,
    },
  );
  if (status.changedFiles.length === 0) {
    gate.ok = false;
    gate.blockedReasons.push('Sem alterações nesta sessão (branch igual à base).');
  }
  if (lv?.ok && lv.sessionId === opts.sessionId && !verifyMatchesTree) {
    gate.warnings.push('Houve alterações depois do último verify OK — corre Verify de novo.');
  }
  return { gate, status, verifyMatchesTree };
}

/**
 * Publish a partir do clone: commit → merge origin/base (pára em conflito, sem perda) → push
 * `anvil/<sessão>` → PR → (opcional) squash merge → (opcional) Ship webhook Contabo.
 * Nunca force-push; nunca toca em main directamente.
 */
export async function publishSessionWorkspace(opts: {
  projectId: string;
  sessionId: string;
  isOwner: boolean;
  authorName: string;
  authorEmail: string;
  title?: string;
  body?: string;
  verifyOverride?: boolean;
  allowMigrations?: boolean;
  merge?: boolean;
  ship?: boolean;
}) {
  const project = await assertGitWorkspace(opts.projectId);
  let evaluated = await evaluateWorkspaceGate(opts);
  // Publish corre o verify (tsc + testes relevantes) sobre o tree exacto que vai ser publicado.
  let verify: VerifyOutcome | null = null;
  if (!evaluated.verifyMatchesTree && !opts.verifyOverride && evaluated.status.changedFiles.length > 0) {
    verify = await runWorkspaceVerify({ projectId: opts.projectId, sessionId: opts.sessionId });
    if (verify.pending) {
      return {
        ok: false as const,
        stage: 'verify',
        gate: evaluated.gate,
        verify,
        error: 'Dependências do workspace ainda a instalar — tenta Publicar de novo dentro de alguns minutos.',
      };
    }
    evaluated = await evaluateWorkspaceGate(opts);
  }
  const { gate, status } = evaluated;
  if (!gate.ok) {
    return {
      ok: false as const,
      stage: 'gate',
      gate,
      verify,
      ...(verify && !verify.ok ? { error: `Verify falhou (tsc/testes):\n${verify.log.slice(-3000)}` } : {}),
    };
  }

  const title =
    opts.title?.trim() ||
    `anvil: ${project.name} (${status.changedFiles.length} ficheiro${status.changedFiles.length === 1 ? '' : 's'})`;
  const author = { name: opts.authorName, email: opts.authorEmail };

  await workspaceAction(opts.sessionId, 'commit', { message: title, author });
  const sync = await workspaceAction<{ ok: boolean; conflicts: string[]; merged?: boolean; log?: string }>(
    opts.sessionId,
    'sync-base',
    { author },
    300_000,
  );
  if (!sync.ok) {
    return {
      ok: false as const,
      stage: 'sync-base',
      gate,
      conflicts: sync.conflicts,
      error: `Conflito ao integrar ${project.defaultBranch || 'main'} — merge abortado, nada perdido. Resolve os ficheiros no chat e tenta de novo.`,
    };
  }

  const push = await workspaceAction<{ branch: string; head: string }>(
    opts.sessionId,
    'push',
    { message: title, author },
    300_000,
  );

  const ref = parseGithubRepoUrl(projectRepoUrl(project));
  const base = project.defaultBranch || 'main';
  const pr =
    (await findOpenPullRequest(ref, push.branch, base)) ||
    (await createPullRequest(ref, {
      title,
      head: push.branch,
      base,
      body:
        opts.body?.trim() ||
        [
          `PR criada pelo **Etholys ANVIL** (projeto \`${project.slug}\`, sessão \`${opts.sessionId}\`).`,
          '',
          `Ficheiros (${status.changedFiles.length}):`,
          ...status.changedFiles.slice(0, 40).map((f) => `- \`${f.status}\` ${f.path}`),
          '',
          gate.warnings.length ? `Avisos: ${gate.warnings.join(' · ')}` : '',
          gate.snapshotNote,
        ].join('\n'),
    }));

  let merged: { sha: string; merged: boolean } | null = null;
  if (opts.merge) {
    if (!opts.isOwner) throw new Error('Só owners podem fazer merge');
    merged = await mergePullRequest(ref, pr.number, { expectedHeadSha: push.head, commitTitle: `${title} (#${pr.number})` });
  }

  let deploy: Awaited<ReturnType<typeof triggerContaboDeploy>> | null = null;
  if (opts.ship && merged?.merged) {
    deploy = await triggerContaboDeploy({
      projectId: project.id,
      prUrl: pr.html_url,
      branch: base,
      note: gate.snapshotNote,
      allowMigrations: opts.allowMigrations === true,
    });
  }

  await mergeAgentMemory(project.id, {
    lastGit: {
      at: new Date().toISOString(),
      branch: push.branch,
      commitSha: push.head,
      prNumber: pr.number,
      prUrl: pr.html_url,
      files: status.changedFiles.length,
      repo: `${ref.owner}/${ref.repo}`,
      sessionId: opts.sessionId,
      mergedSha: merged?.sha,
    },
  });

  return { ok: true as const, stage: 'done', gate, verify, sync, push, pr: { number: pr.number, url: pr.html_url }, merged, deploy };
}
