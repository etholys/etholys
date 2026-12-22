import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildHistoryMessages, compactOldToolResults } from '../../lib/lab-anvil/agent/messages';
import type { LlmAnthropicTurnMessage } from '../../lib/llm-client';

describe('buildHistoryMessages', () => {
  it('drops tool rows and merges consecutive roles', () => {
    const msgs = buildHistoryMessages(
      [
        { role: 'user', content: 'a' },
        { role: 'tool', content: '[read_file] x' },
        { role: 'tool', content: 'tool_results (1)' },
        { role: 'assistant', content: 'b' },
        { role: 'user', content: 'c' },
      ],
      'd',
    );
    assert.deepEqual(msgs, [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'c\n\nd' },
    ]);
  });

  it('always starts with a user message after trimming', () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `m${i}`,
    }));
    const msgs = buildHistoryMessages(rows, 'now');
    assert.equal(msgs[0].role, 'user');
    assert.equal(msgs[msgs.length - 1].role, 'user');
    assert.ok(msgs.length <= 20);
  });
});

describe('compactOldToolResults', () => {
  const big = 'x'.repeat(10_000);
  const turn = (i: number): LlmAnthropicTurnMessage[] => [
    { role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'read_file', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: big }] },
  ];

  it('does nothing below threshold', () => {
    const msgs: LlmAnthropicTurnMessage[] = [{ role: 'user', content: 'go' }, ...turn(1)];
    assert.equal(compactOldToolResults(msgs, 1_000_000), false);
  });

  it('compacts old results and keeps the last 4 intact', () => {
    const msgs: LlmAnthropicTurnMessage[] = [{ role: 'user', content: 'go' }];
    for (let i = 0; i < 8; i++) msgs.push(...turn(i));
    assert.equal(compactOldToolResults(msgs, 1000), true);
    const results = msgs.filter((m) => Array.isArray(m.content) && m.role === 'user');
    const len = (m: LlmAnthropicTurnMessage) =>
      String((m.content as Array<Record<string, unknown>>)[0].content).length;
    assert.ok(len(results[0]) < 2000);
    assert.equal(len(results[results.length - 1]), big.length);
    assert.equal(msgs[0].content, 'go');
  });
});
