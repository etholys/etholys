/**
 * Turnos do agente em curso (por sessão) para o botão «Parar». Em memória: o contentor web
 * de produção é um único processo Node; um restart termina os turnos de qualquer forma.
 */
const running = new Map<string, AbortController>();

export function beginAgentTurn(sessionId: string): AbortController {
  running.get(sessionId)?.abort();
  const ctrl = new AbortController();
  running.set(sessionId, ctrl);
  return ctrl;
}

export function endAgentTurn(sessionId: string, ctrl: AbortController): void {
  if (running.get(sessionId) === ctrl) running.delete(sessionId);
}

/** true se havia um turno a correr e foi sinalizado para parar. */
export function stopAgentTurn(sessionId: string): boolean {
  const ctrl = running.get(sessionId);
  if (!ctrl) return false;
  ctrl.abort();
  running.delete(sessionId);
  return true;
}

export function isAgentTurnRunning(sessionId: string): boolean {
  return running.has(sessionId);
}
