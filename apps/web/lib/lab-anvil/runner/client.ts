/**
 * Cliente HTTP do anvil-runner (workspaces git isolados, rede interna Docker).
 * Contrato: services/anvil-runner/server.mjs
 */

export type RunnerChangedFile = { status: string; path: string };

export type RunnerWorkspaceStatus = {
  workspaceId: string;
  repoUrl: string;
  branch: string;
  baseBranch: string;
  head: string;
  tree: string;
  mergeBase: string;
  ahead: number | null;
  behind: number | null;
  uncommitted: number;
  changedFiles: RunnerChangedFile[];
  deps: { state: string; key?: string; log?: string };
  created?: boolean;
};

export type RunnerExecResult = {
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  output: string;
  truncated: boolean;
};

export type RunnerDiffResult = {
  base: string;
  stat: string;
  patch: string;
  truncated: boolean;
  files: RunnerChangedFile[];
};

export type RunnerVerifyResult = {
  ok: boolean;
  pending: boolean;
  exitCode?: number;
  timedOut?: boolean;
  totalErrors?: number;
  errorsInChanged?: Array<{ file: string; line: number; code: string; message: string }>;
  changedFiles: string[];
  tests?: { ok: boolean; files: string[]; pass?: number; fail?: number } | null;
  tree?: string;
  head?: string;
  log: string;
};

export class RunnerError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = 'RunnerError';
  }
}

export function runnerConfig(): { url: string; secret: string } | null {
  const url = process.env.ANVIL_RUNNER_URL?.trim().replace(/\/+$/, '');
  const secret = process.env.ANVIL_RUNNER_SECRET?.trim();
  if (!url || !secret) return null;
  return { url, secret };
}

export function isRunnerConfigured(): boolean {
  return runnerConfig() !== null;
}

export async function runnerCall<T>(
  path: string,
  body: Record<string, unknown> = {},
  timeoutMs = 120_000,
): Promise<T> {
  const cfg = runnerConfig();
  if (!cfg) throw new RunnerError('ANVIL_RUNNER_URL / ANVIL_RUNNER_SECRET não configurados', 503);
  let res: Response;
  try {
    res = await fetch(`${cfg.url}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.secret}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
  } catch (e) {
    throw new RunnerError(`runner inacessível: ${e instanceof Error ? e.message : String(e)}`, 503);
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new RunnerError(`runner respondeu não-JSON (${res.status}): ${text.slice(0, 200)}`, 502);
  }
  if (!res.ok) {
    const msg = (data as { error?: string })?.error || `runner ${res.status}`;
    throw new RunnerError(msg, res.status);
  }
  return data as T;
}

export function workspaceAction<T>(
  workspaceId: string,
  action: string,
  body: Record<string, unknown> = {},
  timeoutMs?: number,
): Promise<T> {
  return runnerCall<T>(`/v1/workspaces/${encodeURIComponent(workspaceId)}/${action}`, body, timeoutMs);
}

export async function runnerHealth(): Promise<{ ok: boolean; version?: string; github?: boolean; error?: string }> {
  const cfg = runnerConfig();
  if (!cfg) return { ok: false, error: 'not configured' };
  try {
    const res = await fetch(`${cfg.url}/health`, { signal: AbortSignal.timeout(5000), cache: 'no-store' });
    return (await res.json()) as { ok: boolean; version?: string; github?: boolean };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
