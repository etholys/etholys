/**
 * Anexos da Athena: o que se aceita, como vai ao modelo e quanto cabe por pedido.
 * Regra de custo: o que tem texto vai como texto (PDF com camada de texto, Word, Excel, CSV);
 * só imagens e PDFs digitalizados vão em binário.
 */

export const ATHENA_MAX_FILES = 5;
export const ATHENA_MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Limite da API Claude por imagem. */
export const ATHENA_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Texto extraído de um ficheiro (~50 mil tokens). */
export const ATHENA_MAX_TEXT_CHARS = 200_000;
/** Para a classificação do Auto: uma página de PDF digitalizado pesa como ~2 mil caracteres. */
export const NATIVE_PDF_PAGE_CHARS = 2_000;

export const ATTACHMENT_ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.gif,.docx,.xlsx,.xls,.csv,.txt,.md,.json';

export type AttachmentKind = 'image' | 'pdf' | 'text';

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

const TEXT_MIME: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
};

/** Pela extensão (o browser nem sempre manda o tipo certo). null = não aceite. */
export function classifyAttachment(fileName: string): { kind: AttachmentKind; mimeType: string } | null {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName.toLowerCase())?.[1] ?? '';
  if (ext === 'pdf') return { kind: 'pdf', mimeType: 'application/pdf' };
  if (IMAGE_MIME[ext]) return { kind: 'image', mimeType: IMAGE_MIME[ext] };
  if (TEXT_MIME[ext]) return { kind: 'text', mimeType: TEXT_MIME[ext] };
  return null;
}

/** PDF com texto suficiente por página vai como texto; senão é digitalizado e vai nativo. */
export function pdfTextIsUsable(text: string, pages: number): boolean {
  return text.trim().length >= Math.max(200, pages * 100);
}

export type TurnAttachment =
  | { kind: 'text'; name: string; text: string }
  | { kind: 'image' | 'pdf'; name: string; mimeType: string; base64: string; pages?: number }
  | { kind: 'omitted'; name: string };

export type TurnMessage = {
  role: 'user' | 'assistant';
  content: string;
  attachments?: TurnAttachment[];
};

export type AttachmentBudget = { textChars: number; binaryBytes: number };

/** Claude: 200 mil tokens de contexto e 32 MB por pedido. Gemini: contexto maior, 20 MB inline. */
export const ATTACHMENT_BUDGETS: Record<'anthropic' | 'gemini', AttachmentBudget> = {
  anthropic: { textChars: 300_000, binaryBytes: 24 * 1024 * 1024 },
  gemini: { textChars: 1_000_000, binaryBytes: 14 * 1024 * 1024 },
};

/** Da mensagem mais recente para a mais antiga; o que não cabe vira uma nota. */
export function fitAttachments(turns: TurnMessage[], budget: AttachmentBudget): TurnMessage[] {
  let text = 0;
  let binary = 0;
  const out = turns.map((turn) => ({ ...turn }));
  for (let i = out.length - 1; i >= 0; i--) {
    const list = out[i].attachments;
    if (!list?.length) continue;
    out[i].attachments = list.map((item) => {
      if (item.kind === 'omitted') return item;
      if (item.kind === 'text') {
        if (text + item.text.length > budget.textChars) return { kind: 'omitted', name: item.name };
        text += item.text.length;
        return item;
      }
      const bytes = Math.ceil((item.base64.length * 3) / 4);
      if (binary + bytes > budget.binaryBytes) return { kind: 'omitted', name: item.name };
      binary += bytes;
      return item;
    });
  }
  return out;
}

export function attachmentText(item: Extract<TurnAttachment, { kind: 'text' }>): string {
  return `<anexo nome="${item.name}">\n${item.text}\n</anexo>`;
}

export function omittedNote(name: string): string {
  return `[Anexo «${name}» omitido neste pedido: a conversa ficou grande demais. Pede para o voltar a anexar se for preciso.]`;
}

/** Blocos da API Claude para uma mensagem (anexos antes do texto, como a Anthropic recomenda). */
export function anthropicBlocks(turn: TurnMessage): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  for (const item of turn.attachments ?? []) {
    if (item.kind === 'text') blocks.push({ type: 'text', text: attachmentText(item) });
    else if (item.kind === 'omitted') blocks.push({ type: 'text', text: omittedNote(item.name) });
    else if (item.kind === 'image') {
      blocks.push({ type: 'image', source: { type: 'base64', media_type: item.mimeType, data: item.base64 } });
    } else {
      blocks.push({
        type: 'document',
        title: item.name,
        source: { type: 'base64', media_type: 'application/pdf', data: item.base64 },
      });
    }
  }
  if (turn.content) blocks.push({ type: 'text', text: turn.content });
  return blocks;
}

export function geminiParts(turn: TurnMessage): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  for (const item of turn.attachments ?? []) {
    if (item.kind === 'text') parts.push({ text: attachmentText(item) });
    else if (item.kind === 'omitted') parts.push({ text: omittedNote(item.name) });
    else parts.push({ inlineData: { mimeType: item.mimeType, data: item.base64 } });
  }
  if (turn.content) parts.push({ text: turn.content });
  return parts;
}

/** Peso dos anexos para a classificação do Auto. */
export function attachmentWeight(items: TurnAttachment[]): number {
  return items.reduce((sum, item) => {
    if (item.kind === 'text') return sum + item.text.length;
    if (item.kind === 'pdf') return sum + (item.pages || 1) * NATIVE_PDF_PAGE_CHARS;
    return sum;
  }, 0);
}
