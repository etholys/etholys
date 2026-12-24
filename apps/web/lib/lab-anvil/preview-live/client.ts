/**
 * Cliente do contentor anvil-preview (live preview de UMA sessão de cada vez).
 * Contrato: services/anvil-runner/preview.mjs. Desligado salvo ANVIL_PREVIEW_ENABLED=1.
 */
import { handshakeToken, previewOpenUrl } from './gate-token';
import { RunnerError, workspaceAction, type RunnerWorkspaceStatus } from '../runner/client';

export type PreviewMode = 'build' | 'dev';

export type PreviewBuildProgress = {
  step: 'sync' | 'waiting' | 'compile' | 'collect' | 'static' | 'finalize' | 'start';
  label: string;
  pages: { done: number; total: number } | null;
  startedAt: number | null;
  expectedSec: number | null;
  warm: boolean;
  reused: boolean;
  waitReason: string | null;
  progress: number;
  elapsedSec: number;
  etaSec: number | null;
  overdue?: boolean;
};

export type PreviewBuildMetrics = {
  buildSec: number;
  warm: boolean;
  peakMb: number;
  minHostAvailMb: number | null;
  runMb: number | null;
  at: string;
  reused?: boolean;
};

export type PreviewStatus = {
  phase: 'idle' | 'preparing' | 'waiting' | 'building' | 'starting' | 'running' | 'error';
  mode?: PreviewMode;
  build?: PreviewBuildProgress | null;
  metrics?: PreviewBuildMetrics | null;
  workspaceId: string | null;
  startedAt: string | null;
  readyAt: string | null;
  lastActivityAt: number | null;
  idleTimeoutMin: number;
  stopReason: string | null;
  error: string | null;
  publicOrigin: string;
  login: { email: string; password: string };
  memory: {
    hostAvailableMb: number | null;
    containerMb: number | null;
    minHostAvailableMb: number;
    buildFloorMb?: number;
    buildNeedMb?: number;
  };
  errors: string[];
  logTail: string;
};

export type PreviewFetchResult = {
  path: string;
  status: number;
  loggedIn?: boolean;
  location: string | null;
  contentType: string;
  bytes: number;
  snippet: string;
  newLogLines: string;
};

type PreviewConfig = { url: string; secret: string; origin: string };

export function previewConfig(): PreviewConfig | null {
  if (process.env.ANVIL_PREVIEW_ENABLED !== '1') return null;
  const url = process.env.ANVIL_PREVIEW_URL?.trim().replace(/\/+$/, '');
  const secret = process.env.ANVIL_PREVIEW_SECRET?.trim();
  const origin = process.env.ANVIL_PREVIEW_PUBLIC_ORIGIN?.trim().replace(/\/+$/, '');
  if (!url || !secret || !origin) return null;
  return { url, secret, origin };
}

export function isPreviewEnabled(): boolean {
  return previewConfig() !== null;
}

async function previewCall<T>(path: string, body: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
  const cfg = previewConfig();
  if (!cfg) throw new RunnerError('Live preview desactivado (ANVIL_PREVIEW_ENABLED)', 503);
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
    throw new RunnerError(`preview inacessível: ${e instanceof Error ? e.message : String(e)}`, 503);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new RunnerError(data.error || `preview ${res.status}`, res.status);
  return data as T;
}

export function previewStatus(): Promise<PreviewStatus> {
  return previewCall<PreviewStatus>('/v1/preview/status');
}

/**
 * Arranca o preview da sessão (pára qualquer outro). Se as dependências do workspace ainda não
 * existem, pede ao runner para as instalar e devolve `depsPending`.
 */
export async function startSessionPreview(
  sessionId: string,
  opts: { resetDb?: boolean; restart?: boolean; rebuild?: boolean; mode?: PreviewMode } = {},
): Promise<{ status?: PreviewStatus; depsPending?: string }> {
  const ws = await workspaceAction<RunnerWorkspaceStatus>(sessionId, 'status');
  if (ws.deps?.state !== 'ready') {
    if (ws.deps?.state !== 'installing') await workspaceAction(sessionId, 'deps');
    return { depsPending: ws.deps?.state || 'missing' };
  }
  const status = await previewCall<PreviewStatus>('/v1/preview/start', {
    workspaceId: sessionId,
    resetDb: opts.resetDb === true,
    restart: opts.restart === true,
    rebuild: opts.rebuild === true,
    mode: opts.mode === 'dev' ? 'dev' : 'build',
  });
  return { status };
}

export function stopSessionPreview(sessionId: string, reason = 'stopped by user'): Promise<PreviewStatus> {
  return previewCall<PreviewStatus>('/v1/preview/stop', { workspaceId: sessionId, reason });
}

export function fetchSessionPreview(
  sessionId: string,
  path: string,
  opts: { anonymous?: boolean } = {},
): Promise<PreviewFetchResult> {
  return previewCall<PreviewFetchResult>(
    '/v1/preview/fetch',
    { workspaceId: sessionId, path, anonymous: opts.anonymous === true },
    320_000,
  );
}

/** URL de abertura (handshake de 2 min) para quem já passou o controlo de acesso ao projeto. */
export function sessionPreviewOpenUrl(userId: string, sessionId: string, nextPath = '/'): string | null {
  const cfg = previewConfig();
  if (!cfg) return null;
  return previewOpenUrl(cfg.origin, handshakeToken(cfg.secret, userId, sessionId), nextPath);
}

/** Vista do estado para a UI/agente, sem credenciais quando o preview é de outra sessão. */
export function previewViewForSession(status: PreviewStatus, sessionId: string) {
  const mine = status.workspaceId === sessionId;
  return {
    phase: mine ? status.phase : 'idle',
    mode: mine ? (status.mode ?? 'dev') : null,
    build: mine ? (status.build ?? null) : null,
    metrics: status.metrics ?? null,
    otherSessionActive: !mine && status.phase !== 'idle',
    startedAt: mine ? status.startedAt : null,
    readyAt: mine ? status.readyAt : null,
    idleTimeoutMin: status.idleTimeoutMin,
    stopReason: mine ? status.stopReason : null,
    error: mine ? status.error : null,
    login: mine ? status.login : null,
    memory: status.memory,
    errors: mine ? status.errors : [],
    logTail: mine ? status.logTail : '',
  };
}
