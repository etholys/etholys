import { prisma } from '@/lib/prisma';
import { listProjectFiles, readProjectFile } from './sandbox-fs';

const MAX_LIST = 80;
const MAX_FILE_CHARS = 12_000;
const MAX_TOTAL_CHARS = 40_000;

/** Snapshot do sandbox para o prompt do agente (só workspace sandbox). */
export async function buildSandboxContextForPrompt(projectId: string, workspaceKind: string) {
  if (workspaceKind !== 'sandbox') {
    return workspaceKind === 'etholys_monorepo'
      ? 'Workspace: etholys_monorepo (F4 — ainda sem leitura directa do monorepo neste turno).'
      : `Workspace: ${workspaceKind} (sem árvore de ficheiros ANVIL).`;
  }

  const files = await listProjectFiles(projectId);
  if (files.length === 0) {
    return 'Sandbox: (vazio). Podes criar artefactos com path + content (ex.: index.html).';
  }

  const listing = files
    .slice(0, MAX_LIST)
    .map((f) => `- ${f.path} (${f.size}b)`)
    .join('\n');
  const more =
    files.length > MAX_LIST ? `\n… +${files.length - MAX_LIST} ficheiros` : '';

  // Inclui conteúdo dos primeiros ficheiros pequenos (útil para iterar)
  let budget = MAX_TOTAL_CHARS;
  const bodies: string[] = [];
  for (const meta of files.slice(0, 12)) {
    if (budget <= 0) break;
    if (meta.size > MAX_FILE_CHARS) continue;
    const file = await readProjectFile(projectId, meta.path);
    if (!file?.contentText) continue;
    let text = file.contentText;
    if (text.length > MAX_FILE_CHARS) {
      text = text.slice(0, MAX_FILE_CHARS) + '\n…[truncado]';
    }
    if (text.length > budget) continue;
    budget -= text.length;
    bodies.push(`### ${meta.path}\n\`\`\`\n${text}\n\`\`\``);
  }

  return [
    `Sandbox ficheiros (${files.length}):`,
    listing + more,
    bodies.length ? `\nConteúdo recente:\n${bodies.join('\n\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function getSandboxFileCount(projectId: string) {
  return prisma.labAnvilFile.count({ where: { projectId } });
}
