import { prisma } from '@/lib/prisma';
import { listProjectFiles, readProjectFile } from './sandbox-fs';

export type DeployTargetConfig = {
  /** Webhook HTTP para Contabo/custom (F3) */
  webhookUrl?: string;
  webhookSecret?: string;
  /** Headers extra (JSON object) */
  headers?: Record<string, string>;
  /** Preview token (F2) */
  token?: string;
  builtAt?: string;
  fileCount?: number;
  entry?: string;
  lastDeployAt?: string;
  lastDeployStatus?: string;
  lastDeployError?: string;
  publicUrl?: string;
};

function parseConfig(raw: unknown): DeployTargetConfig {
  if (!raw || typeof raw !== 'object') return {};
  return raw as DeployTargetConfig;
}

export type DeployResult = {
  targetId: string;
  kind: string;
  status: string;
  ok: boolean;
  message: string;
  publicUrl?: string;
  responseStatus?: number;
};

/**
 * F3 — dispara deploy para target contabo/custom/staging via webhook.
 * Envia manifest dos ficheiros do sandbox (paths + content texto) no body.
 */
export async function runDeployTarget(opts: {
  projectId: string;
  targetId: string;
  baseUrl?: string;
}) {
  const target = await prisma.labAnvilDeployTarget.findFirst({
    where: { id: opts.targetId, projectId: opts.projectId },
    include: {
      project: {
        select: {
          id: true,
          slug: true,
          name: true,
          workspaceKind: true,
          visibility: true,
          relation: true,
        },
      },
    },
  });
  if (!target) throw new Error('Deploy target não encontrado');

  if (target.kind === 'preview') {
    throw new Error('Usa POST …/preview para o target preview (F2)');
  }

  const cfg = parseConfig(target.configJson);
  if (!cfg.webhookUrl?.trim()) {
    throw new Error(
      `Target ${target.kind} sem webhookUrl em configJson. Configura o URL do hook Contabo/custom.`,
    );
  }

  if (target.project.workspaceKind !== 'sandbox') {
    throw new Error('Deploy F3 actual só empacota sandbox. Monorepo = F4.');
  }

  await prisma.labAnvilDeployTarget.update({
    where: { id: target.id },
    data: { status: 'deploying' },
  });

  const metas = await listProjectFiles(opts.projectId);
  const files: Array<{ path: string; content: string; size: number }> = [];
  for (const m of metas) {
    const f = await readProjectFile(opts.projectId, m.path);
    if (f?.contentText != null) {
      files.push({ path: f.path, content: f.contentText, size: f.size });
    }
  }

  const payload = {
    source: 'etholys-anvil',
    event: 'deploy',
    project: {
      id: target.project.id,
      slug: target.project.slug,
      name: target.project.name,
      visibility: target.project.visibility,
      relation: target.project.relation,
    },
    target: {
      id: target.id,
      kind: target.kind,
      label: target.label,
    },
    files,
    baseUrl: opts.baseUrl || null,
    requestedAt: new Date().toISOString(),
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'Etholys-ANVIL/0.2',
    ...(cfg.headers || {}),
  };
  if (cfg.webhookSecret) {
    headers['X-Anvil-Secret'] = cfg.webhookSecret;
  }

  try {
    const res = await fetch(cfg.webhookUrl.trim(), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(60_000),
    });

    let bodyText = '';
    try {
      bodyText = await res.text();
    } catch {
      bodyText = '';
    }

    let publicUrl = cfg.publicUrl;
    try {
      const parsed = JSON.parse(bodyText) as { url?: string; publicUrl?: string };
      publicUrl = parsed.url || parsed.publicUrl || publicUrl;
    } catch {
      /* ignore */
    }

    const ok = res.ok;
    const nextConfig: DeployTargetConfig = {
      ...cfg,
      lastDeployAt: new Date().toISOString(),
      lastDeployStatus: ok ? 'ok' : `http_${res.status}`,
      lastDeployError: ok ? undefined : bodyText.slice(0, 2000),
      publicUrl,
    };

    const updated = await prisma.labAnvilDeployTarget.update({
      where: { id: target.id },
      data: {
        status: ok ? 'live' : 'error',
        configJson: nextConfig,
      },
    });

    const result: DeployResult = {
      targetId: updated.id,
      kind: updated.kind,
      status: updated.status,
      ok,
      message: ok
        ? `Deploy ${target.kind} OK`
        : `Webhook respondeu ${res.status}: ${bodyText.slice(0, 200)}`,
      publicUrl,
      responseStatus: res.status,
    };
    return { target: updated, result };
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : 'Erro de rede';
    const nextConfig: DeployTargetConfig = {
      ...cfg,
      lastDeployAt: new Date().toISOString(),
      lastDeployStatus: 'error',
      lastDeployError: errMsg,
    };
    const updated = await prisma.labAnvilDeployTarget.update({
      where: { id: target.id },
      data: { status: 'error', configJson: nextConfig },
    });
    return {
      target: updated,
      result: {
        targetId: updated.id,
        kind: updated.kind,
        status: 'error',
        ok: false,
        message: errMsg,
      } satisfies DeployResult,
    };
  }
}
