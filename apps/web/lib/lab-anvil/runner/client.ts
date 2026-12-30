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
  prewarm?: { running: boolean; elapsedSec: number; expectedSec: number; progress: number };
};

export type RunnerExecResult = {
  exitCode: number;
  timedOut: boolean;
  cancelled?: boolean;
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
  cancelled?: boolean;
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

/** Timeout + cancelamento externo (Stop) num só signal; abortar fecha o pedido e o runner mata o comando. */
function runnerSignal(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!external) return timeout;
  const ctrl = new AbortController();
  const abort = (s: AbortSignal) => ctrl.abort(s.reason);
  if (external.aborted) abort(external);
  else {
    external.addEventListener('abort', () => abort(external), { once: true });
    timeout.addEventListener('abort', () => abort(timeout), { once: true });
  }
  return ctrl.signal;
}

export async function runnerCall<T>(
  path: string,
  body: Record<string, unknown> = {},
  timeoutMs = 120_000,
  signal?: AbortSignal,
): Promise<T> {
  const cfg = runnerConfig();
  if (!cfg) throw new RunnerError('ANVIL_RUNNER_URL / ANVIL_RUNNER_SECRET não configurados', 503);
  let res: Response;
  try {
    res = await fetch(`${cfg.url}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.secret}`,
        // Headers chegam já e o runner manda espaços — o fetch do Node corta respostas sem headers aos 300 s.
        'x-anvil-keepalive': '1',
      },
      body: JSON.stringify(body),
      signal: runnerSignal(timeoutMs, signal),
      cache: 'no-store',
    });
  } catch (e) {
    if (signal?.aborted) throw new RunnerError('cancelado pelo utilizador', 499);
    throw new RunnerError(`runner inacessível: ${e instanceof Error ? e.message : String(e)}`, 503);
  }
  const unwrapped = await readRunnerBody(res, signal);
  if (unwrapped.status >= 400) {
    const msg = (unwrapped.data as { error?: string })?.error || `runner ${unwrapped.status}`;
    throw new RunnerError(msg, unwrapped.status);
  }
  return unwrapped.data as T;
}

async function readRunnerBody(res: Response, signal?: AbortSignal): Promise<{ status: number; data: unknown }> {
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    if (signal?.aborted) throw new RunnerError('cancelado pelo utilizador', 499);
    throw new RunnerError(`runner: resposta interrompida (${e instanceof Error ? e.message : String(e)})`, 502);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new RunnerError(`runner respondeu não-JSON (${res.status}): ${text.trim().slice(0, 200)}`, 502);
  }
  const env = data as { __anvil?: number; status?: number; body?: unknown };
  if (res.ok && env && env.__anvil === 1 && typeof env.status === 'number') return { status: env.status, data: env.body };
  return { status: res.status, data };
}

export function workspaceAction<T>(
  workspaceId: string,
  action: string,
  body: Record<string, unknown> = {},
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<T> {
  return runnerCall<T>(`/v1/workspaces/${encodeURIComponent(workspaceId)}/${action}`, body, timeoutMs, signal);
}

/**
 * Stream bruto do terminal interactivo do workspace (sem timeout; termina com `signal`).
 * Devolve o Response do runner (body = bytes do PTY).
 */
export async function openTerminalStream(
  workspaceId: string,
  body: { termId?: string; replay?: boolean },
  signal: AbortSignal,
): Promise<Response> {
  const cfg = runnerConfig();
  if (!cfg) throw new RunnerError('ANVIL_RUNNER_URL / ANVIL_RUNNER_SECRET não configurados', 503);
  const res = await fetch(`${cfg.url}/v1/workspaces/${encodeURIComponent(workspaceId)}/term-stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.secret}` },
    body: JSON.stringify(body),
    signal,
    cache: 'no-store',
  });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new RunnerError(data.error || `runner ${res.status}`, res.status);
  }
  return res;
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
