import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { prisma } from '@/lib/prisma';
import { parseGithubRepoUrl, defaultEtholysRepoUrl } from '../github';
import type { Prisma } from '@prisma/client';
import { workspaceAction, type RunnerVerifyResult } from '../runner/client';

export type VerifyOutcome = {
  ok: boolean;
  mode: 'subprocess' | 'ci_dispatch' | 'skipped' | 'workspace';
  scope: string;
  log: string;
  exitCode?: number | null;
  dispatched?: boolean;
  workflowUrl?: string;
  /** Workspace runner: deps ainda a instalar — repetir. */
  pending?: boolean;
  /** Parado pelo utilizador (não persistido). */
  cancelled?: boolean;
  sessionId?: string;
  /** git write-tree do workspace verificado (publish exige o mesmo tree). */
  tree?: string;
  head?: string;
};

const VERIFY_TIMEOUT_MS = 120_000;

function monorepoRoot(): string | null {
  const fromEnv = process.env.ANVIL_MONOREPO_ROOT?.trim();
  if (fromEnv && existsSync(resolve(fromEnv, 'apps/web/package.json'))) {
    return resolve(fromEnv);
  }
  // Em dev local: cwd típico apps/web ou repo root
  const candidates = [
    resolve(process.cwd(), '../..'),
    resolve(process.cwd(), '..'),
    process.cwd(),
    '/opt/etholys',
  ];
  for (const c of candidates) {
    if (existsSync(resolve(c, 'apps/web/package.json'))) return resolve(c);
  }
  return null;
}

function runSubprocess(cmd: string, args: string[], cwd: string): Promise<VerifyOutcome> {
  return new Promise((resolvePromise) => {
    const chunks: string[] = [];
    const child = spawn(cmd, args, {
      cwd,
      shell: process.platform === 'win32',
      env: { ...process.env, FORCE_COLOR: '0' },
    });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      chunks.push('\n[ANVIL] verify timeout\n');
    }, VERIFY_TIMEOUT_MS);

    child.stdout?.on('data', (d) => chunks.push(String(d)));
    child.stderr?.on('data', (d) => chunks.push(String(d)));
    child.on('close', (code) => {
      clearTimeout(timer);
      const log = chunks.join('').slice(-24_000);
      resolvePromise({
        ok: code === 0,
        mode: 'subprocess',
        scope: args.join(' '),
        log,
        exitCode: code,
      });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolvePromise({
        ok: false,
        mode: 'subprocess',
        scope: args.join(' '),
        log: String(err.message),
        exitCode: null,
      });
    });
  });
}

async function dispatchGithubVerify(projectId: string, slug: string): Promise<VerifyOutcome> {
  const token =
    process.env.ANVIL_GITHUB_TOKEN?.trim() ||
    process.env.GITHUB_TOKEN?.trim() ||
    '';
  if (!token) {
    return {
      ok: false,
      mode: 'ci_dispatch',
      scope: 'anvil-verify.yml',
      log:
        'Verify em subprocess desactivado no servidor (ANVIL_ALLOW_LOCAL_VERIFY≠1). ' +
        'Falta ANVIL_GITHUB_TOKEN para workflow_dispatch. Corre .github/workflows/anvil-verify.yml manualmente.',
      dispatched: false,
    };
  }

  const repoUrl = defaultEtholysRepoUrl();
  const ref = parseGithubRepoUrl(repoUrl);
  const res = await fetch(
    `https://api.github.com/repos/${ref.owner}/${ref.repo}/actions/workflows/anvil-verify.yml/dispatches`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ref: 'main',
        inputs: { project_id: projectId, project_slug: slug },
      }),
    },
  );
  const body = await res.text().catch(() => '');
  const workflowUrl = `https://github.com/${ref.owner}/${ref.repo}/actions/workflows/anvil-verify.yml`;
  if (!res.ok) {
    return {
      ok: false,
      mode: 'ci_dispatch',
      scope: 'anvil-verify.yml',
      log: `workflow_dispatch ${res.status}: ${body.slice(0, 500)}`,
      dispatched: false,
      workflowUrl,
    };
  }
  return {
    ok: true,
    mode: 'ci_dispatch',
    scope: 'anvil-verify.yml',
    log:
      `Workflow anvil-verify.yml disparado para projeto ${slug}. Ver resultado em Actions.\n${workflowUrl}`,
    dispatched: true,
    workflowUrl,
  };
}

async function persistVerify(projectId: string, outcome: VerifyOutcome) {
  const agent = await prisma.labAnvilAgent.findUnique({
    where: { projectId },
    select: { memoryJson: true },
  });
  const prev =
    agent?.memoryJson && typeof agent.memoryJson === 'object' && !Array.isArray(agent.memoryJson)
      ? (agent.memoryJson as Record<string, unknown>)
      : {};
  await prisma.labAnvilAgent.update({
    where: { projectId },
    data: {
      memoryJson: {
        ...prev,
        lastVerify: {
          at: new Date().toISOString(),
          ok: outcome.ok,
          mode: outcome.mode,
          scope: outcome.scope,
          logTail: outcome.log.slice(-4000),
          sessionId: outcome.sessionId,
          tree: outcome.tree,
          head: outcome.head,
        },
      } as Prisma.InputJsonValue,
    },
  });
}

/** Typecheck no clone git da sessão (anvil-runner). Pending não é persistido. */
export async function runWorkspaceVerify(opts: {
  projectId: string;
  sessionId: string;
  signal?: AbortSignal;
}): Promise<VerifyOutcome> {
  const r = await workspaceAction<RunnerVerifyResult>(opts.sessionId, 'verify', {}, 960_000, opts.signal);
  if (r.cancelled) {
    return { ok: false, mode: 'workspace', scope: 'typecheck', log: r.log, sessionId: opts.sessionId, cancelled: true };
  }
  const outcome: VerifyOutcome = {
    ok: r.ok,
    mode: 'workspace',
    scope: 'typecheck',
    log: r.log,
    exitCode: r.exitCode ?? null,
    pending: r.pending,
    sessionId: opts.sessionId,
    tree: r.tree,
    head: r.head,
  };
  if (!r.pending) await persistVerify(opts.projectId, outcome);
  return outcome;
}

export type LastVerifyMemory = {
  ok?: boolean;
  mode?: string;
  sessionId?: string;
  tree?: string;
};

export function readLastVerify(memory: unknown): LastVerifyMemory | null {
  if (!memory || typeof memory !== 'object' || Array.isArray(memory)) return null;
  const lv = (memory as { lastVerify?: LastVerifyMemory }).lastVerify;
  return lv && typeof lv === 'object' ? lv : null;
}

export async function runProjectVerify(opts: {
  projectId: string;
  scope?: 'typecheck' | 'lint';
}): Promise<VerifyOutcome> {
  const project = await prisma.labAnvilProject.findUnique({
    where: { id: opts.projectId },
    select: { id: true, slug: true, workspaceKind: true },
  });
  if (!project) {
    return { ok: false, mode: 'skipped', scope: 'none', log: 'Projeto não encontrado' };
  }

  const scope = opts.scope || 'typecheck';
  const allowLocal = process.env.ANVIL_ALLOW_LOCAL_VERIFY === '1';
  const root = monorepoRoot();

  let outcome: VerifyOutcome;

  if (allowLocal && root) {
    if (scope === 'lint') {
      outcome = await runSubprocess('npx', ['next', 'lint', '--dir', 'app', '--dir', 'lib'], resolve(root, 'apps/web'));
    } else {
      outcome = await runSubprocess(
        'npx',
        ['tsc', '--noEmit', '-p', 'tsconfig.json'],
        resolve(root, 'apps/web'),
      );
    }
    outcome.scope = scope;
  } else {
    outcome = await dispatchGithubVerify(project.id, project.slug);
    // dispatch async — treat as "pending pass" for CI mode with ok=true means dispatched
    if (outcome.dispatched) {
      outcome.ok = false;
      outcome.log += '\n\n[ANVIL] Verify assíncrono em CI — volta quando o workflow terminar.';
    }
  }

  await persistVerify(project.id, outcome);
  return outcome;
}