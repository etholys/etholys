import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lastTurnTodos } from '../../lib/lab-anvil/agent/todos';

const plan = (content: string) => ({ role: 'tool', metaJson: { todos: [{ content, status: 'pending' as const }] } });

describe('lastTurnTodos (painel Plano)', () => {
  it('shows the plan of the last turn that produced one', () => {
    const msgs = [{ role: 'user' }, plan('a'), { role: 'tool', metaJson: {} }, plan('b'), { role: 'assistant' }];
    assert.deepEqual(lastTurnTodos(msgs).map((t) => t.content), ['b']);
  });
  it('is empty when the latest turn made no plan, even if an older turn did', () => {
    const msgs = [{ role: 'user' }, plan('old'), { role: 'assistant' }, { role: 'user' }, { role: 'tool', metaJson: {} }, { role: 'assistant' }];
    assert.deepEqual(lastTurnTodos(msgs), []);
  });
  it('handles empty sessions and a turn still waiting for the agent', () => {
    assert.deepEqual(lastTurnTodos([]), []);
    assert.deepEqual(lastTurnTodos([{ role: 'user' }, plan('x'), { role: 'assistant' }, { role: 'user' }]), []);
  });
});
