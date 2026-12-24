import 'server-only';

import { prisma } from '@/lib/prisma';
import { extractTextDetailed } from '@/lib/siep/extract-file-text';
import {
  ATHENA_MAX_FILE_BYTES,
  ATHENA_MAX_IMAGE_BYTES,
  ATHENA_MAX_TEXT_CHARS,
  classifyAttachment,
  pdfTextIsUsable,
  type TurnAttachment,
} from '@/lib/lab-athena/attachments';
import { AthenaTurnError } from '@/lib/lab-athena/run-turn';

export type AttachmentMeta = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: string;
  pages: number | null;
  /** PDF digitalizado: vai ao modelo como documento, custa mais. */
  native: boolean;
};

const META_SELECT = { id: true, name: true, mimeType: true, size: true, kind: true, pages: true, text: true } as const;

function toMeta(row: { id: string; name: string; mimeType: string; size: number; kind: string; pages: number | null; text: string | null }): AttachmentMeta {
  return {
    id: row.id,
    name: row.name,
    mimeType: row.mimeType,
    size: row.size,
    kind: row.kind,
    pages: row.pages,
    native: row.kind === 'pdf' && !row.text,
  };
}

async function readPdf(buffer: Buffer): Promise<{ text: string; pages: number }> {
  const pdfParse = (await import('pdf-parse')).default;
  try {
    const data = await pdfParse(buffer);
    return { text: (data.text || '').trim(), pages: data.numpages || 1 };
  } catch {
    return { text: '', pages: 1 };
  }
}

export async function ingestAthenaAttachment(ownerId: string, file: File): Promise<AttachmentMeta> {
  const name = (file.name || 'ficheiro').slice(0, 200);
  const type = classifyAttachment(name);
  if (!type) throw new AthenaTurnError(`«${name}»: tipo de ficheiro não suportado.`);
  const limit = type.kind === 'image' ? ATHENA_MAX_IMAGE_BYTES : ATHENA_MAX_FILE_BYTES;
  if (file.size > limit) {
    throw new AthenaTurnError(`«${name}» passa de ${Math.round(limit / (1024 * 1024))} MB.`);
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  let text: string | null = null;
  let pages: number | null = null;

  if (type.kind === 'pdf') {
    const pdf = await readPdf(buffer);
    pages = pdf.pages;
    if (pdfTextIsUsable(pdf.text, pdf.pages)) text = pdf.text.slice(0, ATHENA_MAX_TEXT_CHARS);
    else if (pages > 100) throw new AthenaTurnError(`«${name}» é um PDF digitalizado com mais de 100 páginas.`);
  } else if (type.kind === 'text') {
    const result = await extractTextDetailed(buffer, name, type.mimeType);
    if (!result.text.trim()) throw new AthenaTurnError(`«${name}»: não foi possível ler texto do ficheiro.`);
    text = result.text.slice(0, ATHENA_MAX_TEXT_CHARS);
  }

  const row = await prisma.labAthenaAttachment.create({
    data: { ownerId, name, mimeType: type.mimeType, size: file.size, kind: type.kind, text, pages, data: buffer },
    select: META_SELECT,
  });
  return toMeta(row);
}

/** Anexos carregados e ainda não enviados que ficaram para trás há mais de um dia. */
export async function sweepOrphanAttachments(ownerId: string): Promise<void> {
  await prisma.labAthenaAttachment.deleteMany({
    where: { ownerId, messageId: null, createdAt: { lt: new Date(Date.now() - 86_400_000) } },
  });
}

/** Liga os anexos do composer à mensagem. Só os da própria pessoa e ainda soltos. */
export async function linkAttachments(ownerId: string, messageId: string, ids: string[]): Promise<AttachmentMeta[]> {
  if (!ids.length) return [];
  const rows = await prisma.labAthenaAttachment.findMany({
    where: { id: { in: ids }, ownerId, messageId: null },
    select: META_SELECT,
  });
  if (rows.length !== ids.length) throw new AthenaTurnError('Um dos anexos já não está disponível. Volta a anexá-lo.');
  await prisma.labAthenaAttachment.updateMany({ where: { id: { in: ids }, ownerId, messageId: null }, data: { messageId } });
  return rows.map(toMeta);
}

export async function attachmentMetaByMessage(messageIds: string[]): Promise<Map<string, AttachmentMeta[]>> {
  const map = new Map<string, AttachmentMeta[]>();
  if (!messageIds.length) return map;
  const rows = await prisma.labAthenaAttachment.findMany({
    where: { messageId: { in: messageIds } },
    orderBy: { createdAt: 'asc' },
    select: { ...META_SELECT, messageId: true },
  });
  for (const row of rows) {
    if (!row.messageId) continue;
    if (!map.has(row.messageId)) map.set(row.messageId, []);
    map.get(row.messageId)!.push(toMeta(row));
  }
  return map;
}

/** O que vai ao modelo: texto quando existe; binário só para imagens e PDFs digitalizados. */
export async function turnAttachmentsByMessage(messageIds: string[]): Promise<Map<string, TurnAttachment[]>> {
  const map = new Map<string, TurnAttachment[]>();
  if (!messageIds.length) return map;
  const rows = await prisma.labAthenaAttachment.findMany({
    where: { messageId: { in: messageIds } },
    orderBy: { createdAt: 'asc' },
    select: { messageId: true, name: true, mimeType: true, kind: true, text: true, pages: true, data: true },
  });
  for (const row of rows) {
    if (!row.messageId) continue;
    const item: TurnAttachment =
      row.text != null
        ? { kind: 'text', name: row.name, text: row.text }
        : {
            kind: row.kind === 'image' ? 'image' : 'pdf',
            name: row.name,
            mimeType: row.mimeType,
            base64: Buffer.from(row.data).toString('base64'),
            pages: row.pages ?? undefined,
          };
    if (!map.has(row.messageId)) map.set(row.messageId, []);
    map.get(row.messageId)!.push(item);
  }
  return map;
}
