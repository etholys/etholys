import { createHash } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { isBlockedRepoPath } from './github';

const MAX_PATH_LEN = 512;
const MAX_TEXT_BYTES = 1_500_000; // ~1.5MB texto por ficheiro no DB
const FORBIDDEN_SANDBOX_PREFIXES = [
  'apps/web/',
  'apps/',
  'node_modules/',
  '.git/',
  '.env',
  'prisma/',
];

function splitSafePath(raw: string): string {
  const trimmed = String(raw || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim();
  if (!trimmed) throw new Error('Path vazio');
  if (trimmed.length > MAX_PATH_LEN) throw new Error('Path demasiado longo');
  if (trimmed.includes('\0')) throw new Error('Path inválido');
  const parts = trimmed.split('/').filter(Boolean);
  if (parts.some((p) => p === '..' || p === '.')) {
    throw new Error('Path com traversal não permitido');
  }
  return parts.join('/');
}

/** Normaliza path relativo do sandbox; rejeita traversal e monorepo. */
export function normalizeSandboxPath(raw: string): string {
  const path = splitSafePath(raw);
  const lower = path.toLowerCase();
  for (const bad of FORBIDDEN_SANDBOX_PREFIXES) {
    if (lower === bad.replace(/\/$/, '') || lower.startsWith(bad.toLowerCase())) {
      throw new Error(`Path bloqueado no sandbox: ${path}`);
    }
  }
  return path;
}

/** Paths do repo Git (monorepo / external). */
export function normalizeRepoWorkspacePath(raw: string): string {
  const path = splitSafePath(raw);
  if (isBlockedRepoPath(path)) {
    throw new Error(`Path bloqueado: ${path}`);
  }
  return path;
}

export function sha256Text(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function guessMime(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    js: 'text/javascript; charset=utf-8',
    mjs: 'text/javascript; charset=utf-8',
    json: 'application/json; charset=utf-8',
    md: 'text/markdown; charset=utf-8',
    txt: 'text/plain; charset=utf-8',
    ts: 'text/plain; charset=utf-8',
    tsx: 'text/plain; charset=utf-8',
    jsx: 'text/plain; charset=utf-8',
    svg: 'image/svg+xml',
    xml: 'application/xml',
  };
  return map[ext] || 'text/plain; charset=utf-8';
}

export async function assertSandboxWorkspace(projectId: string) {
  const project = await prisma.labAnvilProject.findUnique({
    where: { id: projectId },
    select: { id: true, workspaceKind: true, visibility: true, status: true },
  });
  if (!project || project.status === 'archived') {
    throw new Error('Projeto não encontrado');
  }
  if (project.workspaceKind !== 'sandbox') {
    throw new Error(
      `Sandbox de ficheiros só para workspaceKind=sandbox (actual: ${project.workspaceKind}). Usa Sync Git (F4) no monorepo.`,
    );
  }
  return project;
}

/** Sandbox OU working copy Git (etholys_monorepo / external_repo). */
export async function assertWritableFileWorkspace(projectId: string) {
  const project = await prisma.labAnvilProject.findUnique({
    where: { id: projectId },
    select: { id: true, workspaceKind: true, visibility: true, status: true },
  });
  if (!project || project.status === 'archived') {
    throw new Error('Projeto não encontrado');
  }
  if (!['sandbox', 'etholys_monorepo', 'external_repo'].includes(project.workspaceKind)) {
    throw new Error(`Workspace sem ficheiros editáveis: ${project.workspaceKind}`);
  }
  return project;
}

function normalizePathForKind(workspaceKind: string, raw: string): string {
  if (workspaceKind === 'sandbox') return normalizeSandboxPath(raw);
  return normalizeRepoWorkspacePath(raw);
}

export async function listProjectFiles(projectId: string) {
  return prisma.labAnvilFile.findMany({
    where: { projectId },
    select: {
      id: true,
      path: true,
      size: true,
      sha256: true,
      mimeType: true,
      updatedAt: true,
      updatedById: true,
    },
    orderBy: { path: 'asc' },
  });
}

export async function readProjectFile(projectId: string, rawPath: string) {
  const project = await assertWritableFileWorkspace(projectId);
  const path = normalizePathForKind(project.workspaceKind, rawPath);
  const file = await prisma.labAnvilFile.findUnique({
    where: { projectId_path: { projectId, path } },
  });
  if (!file) return null;
  return file;
}

export async function writeProjectFile(opts: {
  projectId: string;
  path: string;
  content: string;
  updatedById?: string;
}) {
  const project = await assertWritableFileWorkspace(opts.projectId);
  const path = normalizePathForKind(project.workspaceKind, opts.path);
  const content = opts.content ?? '';
  const byteLen = Buffer.byteLength(content, 'utf8');
  if (byteLen > MAX_TEXT_BYTES) {
    throw new Error(`Ficheiro demasiado grande (>${MAX_TEXT_BYTES} bytes): ${path}`);
  }

  const sha256 = sha256Text(content);
  const mimeType = guessMime(path);

  return prisma.labAnvilFile.upsert({
    where: { projectId_path: { projectId: opts.projectId, path } },
    create: {
      projectId: opts.projectId,
      path,
      contentText: content,
      size: byteLen,
      sha256,
      mimeType,
      updatedById: opts.updatedById || null,
    },
    update: {
      contentText: content,
      size: byteLen,
      sha256,
      mimeType,
      updatedById: opts.updatedById || null,
      storageKey: null,
    },
  });
}

export async function deleteProjectFile(projectId: string, rawPath: string) {
  const project = await assertWritableFileWorkspace(projectId);
  const path = normalizePathForKind(project.workspaceKind, rawPath);
  await prisma.labAnvilFile.deleteMany({ where: { projectId, path } });
  return { path };
}
