import { defaultEtholysRepoUrl } from '../github';
import { isRunnerConfigured, runnerCall, type RunnerWorkspaceStatus } from './client';

export type RunnerProjectRef = {
  workspaceKind: string;
  relation?: string | null;
  repoUrl: string | null;
  defaultBranch?: string | null;
};

/** Projeto git + runner configurado → tools operam num clone real (não LabAnvilFile). */
export function usesRunnerWorkspace(project: RunnerProjectRef): boolean {
  if (!isRunnerConfigured()) return false;
  return project.workspaceKind === 'etholys_monorepo' || project.workspaceKind === 'external_repo';
}

export function projectRepoUrl(project: RunnerProjectRef): string {
  if (project.repoUrl?.trim()) return project.repoUrl.trim();
  if (project.workspaceKind === 'etholys_monorepo' || project.relation === 'etholys_core') {
    return defaultEtholysRepoUrl();
  }
  throw new Error('Projeto sem repoUrl');
}

/** 1 workspace por sessão; branch `anvil/<sessionId>`. Idempotente. */
export function sessionWorkspaceId(sessionId: string): string {
  return sessionId;
}

export function sessionBranch(sessionId: string): string {
  return `anvil/${sessionId}`;
}

export async function ensureSessionWorkspace(
  sessionId: string,
  project: RunnerProjectRef,
): Promise<RunnerWorkspaceStatus> {
  return runnerCall<RunnerWorkspaceStatus>(
    '/v1/workspaces/ensure',
    {
      workspaceId: sessionWorkspaceId(sessionId),
      repoUrl: projectRepoUrl(project).replace(/\.git$/i, ''),
      baseBranch: project.defaultBranch || 'main',
      branch: sessionBranch(sessionId),
    },
    600_000,
  );
}
