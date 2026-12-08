/**
 * Safe JSON helpers for CHORUS client fetches.
 * Production often returns HTML (login, 502, Next error page) instead of JSON —
 * bare `res.json()` then throws `Unexpected token '<'...<!DOCTYPE`.
 */

export type MeetJsonError = {
  error?: string;
  code?: string;
  message?: string;
};

function looksLikeHtml(text: string): boolean {
  const head = text.slice(0, 64).trim().toLowerCase();
  return head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('<?xml');
}

export async function readResponseJson<T extends object = Record<string, unknown>>(
  res: Response,
): Promise<T & MeetJsonError> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  if (!text) {
    return {} as T & MeetJsonError;
  }
  const jsonish = contentType.includes('application/json') || contentType.includes('+json');
  if (!jsonish && looksLikeHtml(text)) {
    const statusHint =
      res.status === 401 || res.status === 403
        ? 'Sessão expirada — volte a entrar.'
        : res.status >= 500
          ? 'Serviço temporariamente indisponível. Tente de novo.'
          : 'Resposta inválida do servidor.';
    return { error: statusHint } as T & MeetJsonError;
  }
  try {
    return JSON.parse(text) as T & MeetJsonError;
  } catch {
    if (looksLikeHtml(text)) {
      return {
        error:
          res.status >= 500
            ? 'Serviço temporariamente indisponível. Tente de novo.'
            : 'Resposta inválida do servidor.',
      } as T & MeetJsonError;
    }
    return { error: 'Resposta inválida do servidor.' } as T & MeetJsonError;
  }
}

export async function fetchMeetJson<T extends object = Record<string, unknown>>(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<{ res: Response; data: T & MeetJsonError }> {
  const res = await fetch(input, init);
  const data = await readResponseJson<T>(res);
  return { res, data };
}
