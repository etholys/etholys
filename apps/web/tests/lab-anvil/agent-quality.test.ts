import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AnthropicStreamAccumulator, AnthropicStreamError, drainSseBuffer } from '../../lib/llm-anthropic-stream';
import {
  buildMentionContext,
  extractMentions,
  mentionQuery,
  rankMentionCandidates,
  MENTION_MAX_LINES,
} from '../../lib/lab-anvil/agent/mentions';
import {
  ANVIL_PREVIEW_TOOLS,
  ANVIL_RUNNER_TOOLS,
  ANVIL_TODO_TOOL,
  normalizeTodos,
  scopeToolsForRole,
} from '../../lib/lab-anvil/agent/tool-definitions';
import { longJsonResponse, sseFrame, wantsEventStream } from '../../lib/lab-anvil/long-response';

describe('AnthropicStreamAccumulator', () => {
  it('rebuilds text + tool_use blocks and streams text deltas', () => {
    const acc = new AnthropicStreamAccumulator();
    const deltas: string[] = [];
    const events = [
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't1', name: 'read_file' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"a.ts"}' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } },
      { type: 'message_stop' },
    ];
    for (const ev of events) {
      const d = acc.apply(ev);
      if (d) deltas.push(d);
    }
    assert.deepEqual(deltas, ['Hel', 'lo']);
    assert.equal(acc.done, true);
    assert.equal(acc.stopReason, 'tool_use');
    assert.deepEqual(acc.usage, { input_tokens: 10, output_tokens: 7 });
    assert.deepEqual(acc.content, [
      { type: 'text', text: 'Hello' },
      { type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'a.ts' } },
    ]);
  });

  it('throws on provider error events', () => {
    const acc = new AnthropicStreamAccumulator();
    assert.throws(
      () => acc.apply({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }),
      AnthropicStreamError,
    );
  });

  it('drainSseBuffer keeps incomplete frames', () => {
    const { events, rest } = drainSseBuffer(
      'event: a\r\ndata: {"type":"message_stop"}\r\n\r\ndata: [DONE]\n\ndata: {"type":"mess',
    );
    assert.deepEqual(events, [{ type: 'message_stop' }]);
    assert.equal(rest, 'data: {"type":"mess');
  });
});

describe('@mentions', () => {
  it('extracts file paths, not people', () => {
    assert.deepEqual(extractMentions('see @apps/web/lib/x.ts and @tiago, also (@README.md) @apps/web/lib/x.ts'), [
      'apps/web/lib/x.ts',
      'README.md',
    ]);
    assert.deepEqual(extractMentions('@../etc/passwd'), []);
    assert.deepEqual(extractMentions('email a@b.com'), []);
  });

  it('sanitizes the search query', () => {
    assert.equal(mentionQuery('@lib/*x;rm'), 'lib/xrm');
    assert.ok(!mentionQuery('../../a').includes('..'));
    assert.equal(mentionQuery('x'.repeat(200)).length, 80);
  });

  it('ranks basename prefix matches first', () => {
    assert.deepEqual(rankMentionCandidates(['a/zpage.tsx', 'b/page.tsx', 'page.tsx', 'b/page.tsx'], 'pag'), [
      'page.tsx',
      'b/page.tsx',
      'a/zpage.tsx',
    ]);
  });

  it('builds context with truncation note', () => {
    const ctx = buildMentionContext([
      { path: 'a.ts', content: 'x', totalLines: MENTION_MAX_LINES + 5 },
      { path: 'b.ts', error: 'not "found"' },
    ]);
    assert.match(ctx, /<file path="a.ts">\nx\n…\(5 more lines/);
    assert.match(ctx, /<file path="b.ts" error="not 'found'" \/>/);
    assert.equal(buildMentionContext([]), '');
  });
});

describe('todos + role scoping', () => {
  it('normalizes todo_write input', () => {
    const todos = normalizeTodos({
      todos: [{ content: ' Do it ', status: 'in_progress' }, { content: '', status: 'pending' }, { content: 'x', status: 'weird' }],
    });
    assert.equal(todos[0].content, 'Do it');
    assert.equal(todos[0].status, 'in_progress');
    assert.ok(todos.every((t) => t.content));
    assert.ok(todos.every((t) => ['pending', 'in_progress', 'completed', 'cancelled'].includes(t.status)));
    assert.deepEqual(normalizeTodos('nope'), []);
    assert.equal(ANVIL_TODO_TOOL.name, 'todo_write');
  });

  it('removes run_command for non-owners only', () => {
    const all = [...ANVIL_RUNNER_TOOLS, ...ANVIL_PREVIEW_TOOLS];
    assert.ok(scopeToolsForRole(all, true).some((t) => t.name === 'run_command'));
    const scoped = scopeToolsForRole(all, false);
    assert.ok(!scoped.some((t) => t.name === 'run_command'));
    assert.equal(scoped.length, all.length - 1);
  });
});

describe('longJsonResponse', () => {
  it('returns plain JSON without event-stream accept', async () => {
    const req = new Request('http://x/api', { method: 'POST' });
    assert.equal(wantsEventStream(req), false);
    const res = await longJsonResponse(req, async () => ({ status: 201, body: { ok: true } }));
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { ok: true });
  });

  it('streams a final result event when asked', async () => {
    const req = new Request('http://x/api', { method: 'POST', headers: { Accept: 'text/event-stream' } });
    assert.equal(wantsEventStream(req), true);
    const res = await longJsonResponse(req, async () => ({ status: 409, body: { error: 'busy' } }));
    const text = await res.text();
    assert.ok(text.includes(sseFrame('result', { status: 409, body: { error: 'busy' } })));
  });
});
