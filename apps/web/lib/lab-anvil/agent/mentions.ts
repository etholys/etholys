/** `@caminho/ficheiro` no chat do ANVIL: autocomplete + anexar conteúdo ao pedido do utilizador. */

const MENTION_RE = /(^|[\s(])@([A-Za-z0-9_.\-/[\]()]+[A-Za-z0-9_\-\])])/g;
export const MAX_MENTIONED_FILES = 4;
export const MENTION_MAX_LINES = 400;

/** Caminhos mencionados (`@apps/web/lib/x.ts`), sem duplicados, na ordem em que aparecem. */
export function extractMentions(text: string): string[] {
  const out: string[] = [];
  for (const m of String(text || '').matchAll(MENTION_RE)) {
    let p = m[2].replace(/^\.\//, '');
    while (p.endsWith(')') && (p.match(/\(/g) || []).length < (p.match(/\)/g) || []).length) p = p.slice(0, -1);
    if (!p.includes('/') && !p.includes('.')) continue; // @alguém, não ficheiro
    if (p.includes('..')) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** Termo de pesquisa seguro para o glob do runner. */
export function mentionQuery(raw: unknown): string {
  return String(raw ?? '')
    .replace(/^@/, '')
    .replace(/[^A-Za-z0-9_.\-/]/g, '')
    .replace(/\.\.+/g, '.')
    .slice(0, 80);
}

/** Basename que começa pelo termo primeiro, depois caminhos mais curtos. */
export function rankMentionCandidates(files: string[], q: string): string[] {
  const needle = q.toLowerCase().split('/').pop() || q.toLowerCase();
  const score = (f: string) => {
    const base = (f.split('/').pop() || f).toLowerCase();
    return (base.startsWith(needle) ? 0 : base.includes(needle) ? 1 : 2) * 1000 + f.length;
  };
  return [...new Set(files)].sort((a, b) => score(a) - score(b));
}

export type MentionedFile = { path: string; content?: string; totalLines?: number; error?: string };

/** Bloco anexado à mensagem enviada ao modelo (não ao histórico persistido). */
export function buildMentionContext(files: MentionedFile[]): string {
  if (!files.length) return '';
  const parts = files.map((f) => {
    if (f.error) return `<file path="${f.path}" error="${f.error.replace(/"/g, "'")}" />`;
    const more =
      f.totalLines && f.totalLines > MENTION_MAX_LINES
        ? `\n…(${f.totalLines - MENTION_MAX_LINES} more lines — use read_file with offset)`
        : '';
    return `<file path="${f.path}">\n${f.content || ''}${more}\n</file>`;
  });
  return `\n\n<mentioned_files>\nThe user referenced these files with @ (current workspace content):\n${parts.join('\n')}\n</mentioned_files>`;
}
