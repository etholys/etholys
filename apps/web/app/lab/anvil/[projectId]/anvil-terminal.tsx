'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2, RotateCcw, Plug } from 'lucide-react';
import '@xterm/xterm/css/xterm.css';
import { readSse } from '@/lib/lab-anvil/client-fetch';

type Status = 'connecting' | 'open' | 'closed' | 'error';

type Labels = {
  title: string;
  connecting: string;
  closed: string;
  reconnect: string;
  restart: string;
  hint: string;
};

/**
 * Shell interactiva (bash num PTY do runner) do workspace da sessão — xterm.js.
 * Saída por SSE; teclas agrupadas (~25 ms) e enviadas por ordem.
 */
export default function AnvilTerminal({ sessionId, labels }: { sessionId: string; labels: Labels }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>('connecting');
  const [error, setError] = useState('');
  const [nonce, setNonce] = useState(0);
  const termIdRef = useRef<string | null>(null);

  useEffect(() => {
    let disposed = false;
    const streamAbort = new AbortController();
    let cleanup: (() => void) | null = null;
    setStatus('connecting');
    setError('');

    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      if (disposed || !hostRef.current) return;
      const term = new Terminal({
        cursorBlink: true,
        fontSize: 13,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        scrollback: 5000,
        theme: { background: '#020617', foreground: '#e2e8f0', cursor: '#fbbf24' },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(hostRef.current);
      try {
        fit.fit();
      } catch {
        /* host sem tamanho ainda */
      }

      const api = `/api/lab/anvil/sessions/${sessionId}/terminal`;
      let chain: Promise<unknown> = Promise.resolve();
      const post = (body: Record<string, unknown>) => {
        chain = chain
          .then(() =>
            fetch(api, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...body, termId: termIdRef.current }),
            }),
          )
          .then((r) => {
            if (r.status === 404 || r.status === 409) setStatus('closed');
          })
          .catch(() => {});
        return chain;
      };

      let pending = '';
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      const onData = term.onData((d) => {
        pending += d;
        if (!flushTimer) {
          flushTimer = setTimeout(() => {
            flushTimer = null;
            const data = pending;
            pending = '';
            if (data) post({ action: 'input', data });
          }, 25);
        }
      });
      let resizeTimer: ReturnType<typeof setTimeout> | null = null;
      const onResize = term.onResize(({ cols, rows }) => {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => post({ action: 'resize', cols, rows }), 200);
      });
      const ro = new ResizeObserver(() => {
        try {
          fit.fit();
        } catch {
          /* ignore */
        }
      });
      ro.observe(hostRef.current);
      cleanup = () => {
        onData.dispose();
        onResize.dispose();
        ro.disconnect();
        term.dispose();
      };

      const res = await fetch(api, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'open', cols: term.cols, rows: term.rows }),
      });
      const data = (await res.json().catch(() => ({}))) as { termId?: string; error?: string };
      if (disposed) return;
      if (!res.ok || !data.termId) {
        setStatus('error');
        setError(data.error || `HTTP ${res.status}`);
        return;
      }
      termIdRef.current = data.termId;
      const s = await fetch(`${api}?termId=${encodeURIComponent(data.termId)}`, { signal: streamAbort.signal }).catch(
        () => null,
      );
      if (disposed) return;
      if (!s || !s.ok || !s.body) {
        setStatus('error');
        setError(s ? `HTTP ${s.status}` : 'stream');
        return;
      }
      setStatus('open');
      term.focus();
      try {
        await readSse(s.body, (ev, d) => {
          if (ev === 'data') term.write(String(d));
          else if (ev === 'exit') setStatus('closed');
        });
      } catch {
        /* stream cortado */
      }
      if (!disposed) setStatus((cur) => (cur === 'open' ? 'closed' : cur));
    })().catch((e) => {
      if (!disposed) {
        setStatus('error');
        setError(e instanceof Error ? e.message : String(e));
      }
    });

    return () => {
      disposed = true;
      streamAbort.abort();
      cleanup?.();
    };
  }, [sessionId, nonce]);

  const restart = async () => {
    await fetch(`/api/lab/anvil/sessions/${sessionId}/terminal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'close' }),
    }).catch(() => {});
    setNonce((n) => n + 1);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-[10px] uppercase text-slate-500 flex items-center gap-2">
          {labels.title}
          {status === 'connecting' && (
            <span className="flex items-center gap-1 normal-case text-amber-300">
              <Loader2 className="w-3 h-3 animate-spin" />
              {labels.connecting}
            </span>
          )}
          {status === 'open' && <span className="w-2 h-2 rounded-full bg-emerald-400" />}
          {(status === 'closed' || status === 'error') && (
            <span className="normal-case text-red-300">
              {labels.closed}
              {error ? ` — ${error}` : ''}
            </span>
          )}
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setNonce((n) => n + 1)}
            className="flex items-center gap-1 px-2 py-1 text-xs rounded-lg border border-slate-600 text-slate-300 hover:bg-slate-800"
          >
            <Plug className="w-3 h-3" />
            {labels.reconnect}
          </button>
          <button
            type="button"
            onClick={restart}
            className="flex items-center gap-1 px-2 py-1 text-xs rounded-lg border border-slate-600 text-slate-300 hover:bg-slate-800"
          >
            <RotateCcw className="w-3 h-3" />
            {labels.restart}
          </button>
        </div>
      </div>
      <div ref={hostRef} className="h-[45vh] w-full rounded-xl border border-slate-800 bg-slate-950 p-2 overflow-hidden" />
      <p className="text-[11px] text-slate-500">{labels.hint}</p>
    </div>
  );
}
