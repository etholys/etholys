export type TodoItem = { content: string; status: 'pending' | 'in_progress' | 'completed' | 'cancelled' };

type MessageLike = { role: string; metaJson?: { todos?: unknown } | null };

/** Plano do último turno (depois da última mensagem do utilizador); vazio se esse turno não fez todo_write. */
export function lastTurnTodos(messages: MessageLike[]): TodoItem[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user') return [];
    const todos = m.role === 'tool' ? m.metaJson?.todos : undefined;
    if (Array.isArray(todos)) return todos as TodoItem[];
  }
  return [];
}
