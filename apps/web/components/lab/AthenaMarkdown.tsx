'use client';

import { useState, type ReactNode } from 'react';

function inlineNodes(text: string, key: string): ReactNode[] {
  const re = /(`[^`\n]+`)|(\*\*[^*]+?\*\*)|(\[[^\]]+\]\(https?:\/\/[^\s)]+\))|(\*[^*\n]+?\*)/g;
  const nodes: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const match of text.matchAll(re)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    const token = match[0];
    const id = `${key}-${i++}`;
    if (token.startsWith('`')) {
      nodes.push(
        <code key={id} className="rounded bg-black/30 px-1 py-0.5 text-[0.92em]">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={id}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('[')) {
      const label = token.slice(1, token.indexOf(']'));
      const href = token.slice(token.indexOf('(') + 1, -1);
      nodes.push(
        <a key={id} href={href} target="_blank" rel="noreferrer" className="underline decoration-white/30 underline-offset-2 hover:decoration-white/70">
          {label}
        </a>,
      );
    } else {
      nodes.push(<em key={id}>{token.slice(1, -1)}</em>);
    }
    last = index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function CodeBlock({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="my-3 overflow-hidden rounded-xl border border-white/10 bg-black/30">
      <div className="flex justify-end px-2 py-1">
        <button
          type="button"
          className="text-[11px] text-[#b7b2a8] hover:text-white"
          onClick={() => {
            void navigator.clipboard.writeText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? 'Copiado' : 'Copiar'}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 pb-3 text-[13px] leading-relaxed">
        <code>{code.replace(/\n$/, '')}</code>
      </pre>
    </div>
  );
}

export function AthenaMarkdown({ text }: { text: string }) {
  const chunks = text.split(/```/);
  const blocks: ReactNode[] = [];
  chunks.forEach((chunk, index) => {
    if (index % 2 === 1) {
      const nl = chunk.indexOf('\n');
      const code = nl >= 0 ? chunk.slice(nl + 1) : chunk;
      blocks.push(<CodeBlock key={`c-${index}`} code={code} />);
      return;
    }
    const lines = chunk.split('\n');
    let list: { ordered: boolean; items: string[] } | null = null;
    const flush = () => {
      if (!list) return;
      const Tag = list.ordered ? 'ol' : 'ul';
      const items = list.items;
      blocks.push(
        <Tag key={`l-${index}-${blocks.length}`} className={`my-2 space-y-1 pl-5 ${list.ordered ? 'list-decimal' : 'list-disc'}`}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{inlineNodes(item, `li-${index}-${itemIndex}`)}</li>
          ))}
        </Tag>,
      );
      list = null;
    };
    lines.forEach((line, lineIndex) => {
      const bullet = /^(\s*[-*])\s+(.+)$/.exec(line);
      const numbered = /^(\s*\d+\.)\s+(.+)$/.exec(line);
      if (bullet || numbered) {
        const ordered = Boolean(numbered);
        const item = (numbered || bullet)?.[2] || '';
        if (!list || list.ordered !== ordered) {
          flush();
          list = { ordered, items: [item] };
        } else list.items.push(item);
        return;
      }
      flush();
      if (!line.trim()) return;
      const heading = /^(#{1,3})\s+(.+)$/.exec(line);
      if (heading) {
        const level = heading[1].length;
        const className = level === 1 ? 'mb-2 mt-4 text-xl font-semibold' : level === 2 ? 'mb-2 mt-3 text-lg font-semibold' : 'mb-1 mt-3 font-semibold';
        blocks.push(
          <p key={`h-${index}-${lineIndex}`} className={className}>
            {inlineNodes(heading[2], `h-${index}-${lineIndex}`)}
          </p>,
        );
        return;
      }
      if (line.startsWith('>')) {
        blocks.push(
          <blockquote key={`q-${index}-${lineIndex}`} className="my-2 border-l-2 border-white/20 pl-3 text-[#d9d4c8]">
            {inlineNodes(line.replace(/^>\s?/, ''), `q-${index}-${lineIndex}`)}
          </blockquote>,
        );
        return;
      }
      blocks.push(
        <p key={`p-${index}-${lineIndex}`} className="my-2 whitespace-pre-wrap">
          {inlineNodes(line, `p-${index}-${lineIndex}`)}
        </p>,
      );
    });
    flush();
  });
  return <div className="text-[15.5px] leading-7 text-[#f3f0e8]">{blocks}</div>;
}
