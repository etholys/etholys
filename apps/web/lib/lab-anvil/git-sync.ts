import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  createBlob,
  createCommit,
  createOrUpdateBranch,
  createPullRequest,
  createTree,
  defaultEtholysRepoUrl,
  getBranchHeadSha,
  getFileText,
  isBlockedRepoPath,
  isTextyPath,
  listRepoTree,
  parseGithubRepoUrl,
  type GithubRepoRef,
} from './github';
import { guessMime, normalizeRepoWorkspacePath, sha256Text } from './sandbox-fs';

const MAX_SYNC_FILES = 120;
const MAX_FILE_BYTES = 800_000;

type AgentMemory = Record<string, unknown>;

export async function mergeAgentMemory(projectId: string, patch: AgentMemory): Promise<void> {
  const agent = await prisma.labAnvilAgent.findUnique({
    where: { projectId },
    select: { memoryJson: true },
  });
  const prev =
    agent?.memoryJson && typeof agent.memoryJson === 'object' && !Array.isArray(agent.memoryJson)
      ? (agent.memoryJson as AgentMemory)
      : {};
  await prisma.labAnvilAgent.update({
    where: { projectId },
    data: { memoryJson: { ...prev, ...patch } as Prisma.InputJsonValue },
  });
}

export function normalizeRepoFilePath(raw: string): string {
  return normalizeRepoWorkspacePath(raw);
}

export async function assertGitWorkspace(projectId: string) {
  const project = await prisma.labAnvilProject.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      slug: true,
      name: true,
      workspaceKind: true,
      visibility: true,
      status: true,
      repoUrl: true,
      repoPath: true,
      defaultBranch: true,
      relation: true,
    },
  });
  if (!project || project.status === 'archived') {
    throw new Error('Projeto não encontrado');
  }
  if (project.workspaceKind !== 'etholys_monorepo' && project.workspaceKind !== 'external_repo') {
    throw new Error(
      `Git só para etholys_monorepo / external_repo (actual: ${project.workspaceKind})`,
    );
  }
  return project;
}

/** Projetos que usam LabAnvilFile como working copy (sandbox ou git). */
export async function assertFileWorkspace(projectId: string) {
  const project = await prisma.labAnvilProject.findUnique({
    where: { id: projectId },
    select: { id: true, workspaceKind: true, visibility: true, status: true },
  });
  if (!project || project.status === 'archived') {
    throw new Error('Projeto não encontrado');
  }
  const ok = ['sandbox', 'etholys_monorepo', 'external_repo'].includes(project.workspaceKind);
  if (!ok) {
    throw new Error(`Workspace sem ficheiros: ${project.workspaceKind}`);
  }
  return project;
}

function resolveRepoUrl(project: { repoUrl: string | null; relation: string; workspaceKind: string }) {
  if (project.repoUrl?.trim()) return project.repoUrl.trim();
  if (project.workspaceKind === 'etholys_monorepo' || project.relation === 'etholys_core') {
    return defaultEtholysRepoUrl();
  }
  throw new Error('Define repoUrl no projeto (Settings) ou ANVIL_DEFAULT_REPO_URL');
}

function underPrefix(path: string, prefix: string | null | undefined): boolean {
  const p = (prefix || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!p || p === '.') return true;
  return path === p || path.startsWith(`${p}/`);
}

export async function syncProjectFromGithub(opts: {
  projectId: string;
  updatedById: string;
  /** Paths exactos a puxar; se vazio, usa árvore filtrada por repoPath. */
  paths?: string[];
  maxFiles?: number;
}) {
  const project = await assertGitWorkspace(opts.projectId);
  const repoUrl = resolveRepoUrl(project);
  const ref = parseGithubRepoUrl(repoUrl);
  const branch = project.defaultBranch || 'main';
  const { treeSha } = await getBranchHeadSha(ref, branch);

  const maxFiles = Math.min(opts.maxFiles || MAX_SYNC_FILES, MAX_SYNC_FILES);
  let targets: string[] = [];

  if (opts.paths?.length) {
    targets = opts.paths.map(normalizeRepoFilePath).filter((p) => underPrefix(p, project.repoPath));
  } else {
    const tree = await listRepoTree(ref, treeSha, { recursive: true });
    targets = tree
      .filter((t) => t.type === 'blob' && (t.size || 0) <= MAX_FILE_BYTES)
      .map((t) => t.path)
      .filter((p) => underPrefix(p, project.repoPath))
      .filter((p) => isTextyPath(p) && !isBlockedRepoPath(p))
      .slice(0, maxFiles);
  }

  let written = 0;
  const errors: string[] = [];

  for (const path of targets) {
    try {
      const { content } = await getFileText(ref, path, branch);
      if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
        errors.push(`${path}: demasiado grande`);
        continue;
      }
      await prisma.labAnvilFile.upsert({
        where: { projectId_path: { projectId: project.id, path } },
        create: {
          projectId: project.id,
          path,
          contentText: content,
          size: Buffer.byteLength(content, 'utf8'),
          sha256: sha256Text(content),
          mimeType: guessMime(path),
          updatedById: opts.updatedById,
        },
        update: {
          contentText: content,
          size: Buffer.byteLength(content, 'utf8'),
          sha256: sha256Text(content),
          mimeType: guessMime(path),
          updatedById: opts.updatedById,
        },
      });
      written += 1;
    } catch (e) {
      errors.push(`${path}: ${e instanceof Error ? e.message : 'erro'}`);
    }
  }

  const summary = {
    repo: `${ref.owner}/${ref.repo}`,
    branch,
    written,
    requested: targets.length,
    errors: errors.slice(0, 20),
  };

  await mergeAgentMemory(project.id, {
    lastSync: { at: new Date().toISOString(), ...summary },
  });

  return summary;
}

export async function openPullRequestFromProject(opts: {
  projectId: string;
  title?: string;
  body?: string;
  branchName?: string;
  authorName?: string;
  authorEmail?: string;
}) {
  const project = await assertGitWorkspace(opts.projectId);
  const repoUrl = resolveRepoUrl(project);
  const ref = parseGithubRepoUrl(repoUrl);
  const base = project.defaultBranch || 'main';

  const files = await prisma.labAnvilFile.findMany({
    where: { projectId: project.id },
    select: { path: true, contentText: true },
  });
  const changed = files.filter(
    (f) => f.contentText != null && underPrefix(f.path, project.repoPath) && !isBlockedRepoPath(f.path),
  );
  if (changed.length === 0) {
    throw new Error('Sem ficheiros no working copy. Faz Sync from GitHub e edita no ANVIL.');
  }

  const { sha: parentSha, treeSha: baseTreeSha } = await getBranchHeadSha(ref, base);

  const blobs: Array<{ path: string; blobSha: string }> = [];
  for (const f of changed) {
    const blobSha = await createBlob(ref, f.contentText as string);
    blobs.push({ path: f.path, blobSha });
  }

  const treeSha = await createTree(ref, baseTreeSha, blobs);
  const branch =
    opts.branchName?.trim() ||
    `anvil/${project.slug}-${Date.now().toString(36)}`.replace(/[^a-zA-Z0-9/_-]/g, '-');

  const message =
    opts.title?.trim() ||
    `anvil: ${project.name} (${changed.length} ficheiro${changed.length === 1 ? '' : 's'})`;

  const commitSha = await createCommit(ref, {
    message,
    treeSha,
    parentSha,
    authorName: opts.authorName,
    authorEmail: opts.authorEmail,
  });
  await createOrUpdateBranch(ref, branch, commitSha);

  const pr = await createPullRequest(ref, {
    title: message,
    body:
      opts.body?.trim() ||
      [
        `PR criada pelo **Etholys ANVIL** (projeto \`${project.slug}\`).`,
        '',
        `Branch: \`${branch}\` → \`${base}\``,
        `Ficheiros: ${changed.length}`,
        '',
        'Rever no GitHub; depois deploy Contabo (Ship) ou merge + pipeline.',
      ].join('\n'),
    head: branch,
    base,
  });

  await mergeAgentMemory(project.id, {
    lastGit: {
      at: new Date().toISOString(),
      branch,
      commitSha,
      prNumber: pr.number,
      prUrl: pr.html_url,
      files: changed.length,
      repo: `${ref.owner}/${ref.repo}`,
    },
  });

  return {
    branch,
    commitSha,
    prNumber: pr.number,
    prUrl: pr.html_url,
    files: changed.length,
    repo: `${ref.owner}/${ref.repo}` as const,
    ref: ref as GithubRepoRef,
  };
}

export async function triggerContaboDeploy(opts: {
  projectId: string;
  prUrl?: string;
  branch?: string;
  note?: string;
  /** Nunca migrate deploy automático em prod; só informativo no webhook. */
  allowMigrations?: boolean;
}) {
  const webhook =
    process.env.ANVIL_CONTABO_DEPLOY_WEBHOOK?.trim() ||
    process.env.ANVIL_DEPLOY_WEBHOOK?.trim() ||
    '';
  if (!webhook) {
    throw new Error(
      'Falta ANVIL_CONTABO_DEPLOY_WEBHOOK no .env (URL que no Contabo corre deploy-forge-web.sh).',
    );
  }

  const project = await prisma.labAnvilProject.findUnique({
    where: { id: opts.projectId },
    select: { id: true, slug: true, name: true, repoUrl: true, relation: true, workspaceKind: true },
  });
  if (!project) throw new Error('Projeto não encontrado');

  const secret = process.env.ANVIL_CONTABO_DEPLOY_SECRET?.trim() || '';
  const res = await fetch(webhook, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
    },
    body: JSON.stringify({
      source: 'etholys-anvil',
      action: 'deploy-web',
      projectId: project.id,
      slug: project.slug,
      name: project.name,
      repoUrl: project.repoUrl || defaultEtholysRepoUrl(),
      branch: opts.branch || 'main',
      prUrl: opts.prUrl || null,
      note: opts.note || null,
      allowMigrations: opts.allowMigrations === true,
      at: new Date().toISOString(),
    }),
  });

  const text = await res.text().catch(() => '');
  if (!res.ok) {
    throw new Error(`Deploy webhook ${res.status}: ${text.slice(0, 300)}`);
  }

  await mergeAgentMemory(project.id, {
    lastDeploy: {
      at: new Date().toISOString(),
      status: res.status,
      branch: opts.branch || 'main',
      prUrl: opts.prUrl || null,
    },
  });

  return { ok: true, status: res.status, body: text.slice(0, 500) };
}
