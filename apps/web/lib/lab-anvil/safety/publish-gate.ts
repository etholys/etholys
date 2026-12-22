import { isBlockedRepoPath } from '../github';
import { listProjectFiles } from '../sandbox-fs';

export type PublishGateFileRef = {
  path: string;
  updatedById?: string | null;
};

export type PublishGateInput = {
  projectId: string;
  verifyPassed?: boolean;
  verifyOverridden?: boolean;
  isOwner: boolean;
  shipIncludesMigrations?: boolean;
  /** Testes offline — evita Prisma. */
  filesOverride?: PublishGateFileRef[];
};

export type PublishGateResult = {
  ok: boolean;
  blockedReasons: string[];
  warnings: string[];
  snapshotNote: string;
  changedPaths: string[];
};

const FORBIDDEN_SHIP_SUFFIXES = [/^\.env$/i, /(^|\/)\.env\./i, /\.pem$/i, /\.key$/i];

function isForbiddenShipPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (isBlockedRepoPath(path)) return true;
  for (const re of FORBIDDEN_SHIP_SUFFIXES) {
    if (re.test(lower)) return true;
  }
  if (lower.includes('node_modules/')) return true;
  return false;
}

export function isPrismaMigrationPath(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    lower.includes('prisma/migrations/') &&
    (lower.endsWith('.sql') || lower.includes('/migration.sql'))
  );
}

export function isPrismaSchemaPath(path: string): boolean {
  return /(^|\/)prisma\/schema\.prisma$/i.test(path);
}

export function evaluatePublishGateFromFiles(
  files: PublishGateFileRef[],
  input: Omit<PublishGateInput, 'projectId' | 'filesOverride'>,
): PublishGateResult {
  const blockedReasons: string[] = [];
  const warnings: string[] = [];
  const paths = files.map((f) => f.path);
  const dangerous = paths.filter(isForbiddenShipPath);
  /** Só migrations tocadas no ANVIL (updatedById), não cópia histórica do sync. */
  const migrations = files
    .filter((f) => (isPrismaMigrationPath(f.path) || isPrismaSchemaPath(f.path)) && f.updatedById)
    .map((f) => f.path);

  if (dangerous.length > 0) {
    blockedReasons.push(
      `Working copy contém ficheiros bloqueados para publish: ${dangerous.slice(0, 8).join(', ')}${dangerous.length > 8 ? '…' : ''}`,
    );
  }

  if (migrations.length > 0 && !input.shipIncludesMigrations) {
    blockedReasons.push(
      `Alterações ANVIL em schema/migrations Prisma (${migrations.length}): ${migrations.slice(0, 3).join(', ')}. Publish bloqueado sem allowMigrations — o contentor web corre migrate deploy ao arrancar.`,
    );
  } else if (migrations.length > 0 && input.shipIncludesMigrations) {
    warnings.push(
      `allowMigrations=true: ${migrations.length} ficheiro(s) migration no working copy — confirmar DBA/backup antes de merge.`,
    );
  }

  if (!input.verifyPassed && !input.verifyOverridden) {
    blockedReasons.push(
      'Verify não passou (ou ainda não correu). Corre Test → Verify ou use override (owners apenas).',
    );
  } else if (input.verifyOverridden && !input.isOwner) {
    blockedReasons.push('Só owners podem fazer publish sem verify OK.');
  } else if (input.verifyOverridden) {
    warnings.push('Publish com override de verify (owner).');
  }

  const snapshotNote = [
    `snapshot_at=${new Date().toISOString()}`,
    `files=${paths.length}`,
    `paths_sample=${paths.slice(0, 20).join(',')}`,
  ].join('; ');

  return {
    ok: blockedReasons.length === 0,
    blockedReasons,
    warnings,
    snapshotNote,
    changedPaths: paths,
  };
}

/** Checklist antes de PR / Ship. Não apaga dados — só bloqueia caminhos perigosos e verify em falta. */
export async function evaluatePublishGate(input: PublishGateInput): Promise<PublishGateResult> {
  const files =
    input.filesOverride ?? (await listProjectFiles(input.projectId));
  return evaluatePublishGateFromFiles(files, input);
}