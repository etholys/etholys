import test from 'node:test';
import assert from 'node:assert/strict';
import { clampEffort, resolveModelChoice } from '../../lib/lab-athena/models';
import { coalesceTurns, titleFromMessage } from '../../lib/lab-athena/prompt';
import { consumeAnthropicEvent, consumeGeminiChunk, explainProviderFailure } from '../../lib/lab-athena/parse';

test('defaults to Sonnet 5.5 at medium effort', () => {
  const choice = resolveModelChoice(undefined, undefined);
  assert.equal(choice.model.id, 'claude-sonnet-5-5');
  assert.equal(choice.effort, 'medium');
});

test('steps effort down when the model has no máximo', () => {
  const choice = resolveModelChoice('gemini-4-carbon', 'max');
  assert.equal(choice.model.id, 'gemini-4-carbon');
  assert.equal(choice.effort, 'high');
  assert.equal(clampEffort(choice.model, 'low'), 'low');
});

test('titles stay on one short line', () => {
  assert.equal(titleFromMessage('  um\nnome  '), 'um nome');
  assert.equal(titleFromMessage('x'.repeat(80)).endsWith('…'), true);
  assert.ok(titleFromMessage('x'.repeat(80)).length <= 72);
});

test('drops a leading assistant turn and merges neighbors', () => {
  const turns = coalesceTurns([
    { role: 'assistant', content: 'olá' },
    { role: 'user', content: 'a' },
    { role: 'user', content: 'b' },
  ]);
  assert.deepEqual(turns, [{ role: 'user', content: 'a\n\nb' }]);
});

test('reads Claude text and web search, skips thinking', () => {
  const tools = new Map<number, { name: string; json: string }>();
  const thinking = consumeAnthropicEvent(
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'segredo' } },
    tools,
  );
  assert.deepEqual(thinking, []);
  const text = consumeAnthropicEvent(
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Olá' } },
    tools,
  );
  assert.deepEqual(text, [{ type: 'text', text: 'Olá' }]);
  consumeAnthropicEvent(
    { type: 'content_block_start', index: 1, content_block: { type: 'server_tool_use', name: 'web_search', input: {} } },
    tools,
  );
  consumeAnthropicEvent(
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"query":"koinelys marca"}' } },
    tools,
  );
  const done = consumeAnthropicEvent({ type: 'content_block_stop', index: 1 }, tools);
  assert.deepEqual(done, [{ type: 'search', query: 'koinelys marca' }]);
});

test('skips Gemini thoughts and keeps the answer plus the query', () => {
  const pieces = consumeGeminiChunk({
    candidates: [
      {
        content: { parts: [{ thought: true, text: 'raciocínio' }, { text: 'Resposta' }] },
        groundingMetadata: { webSearchQueries: ['etholys'] },
      },
    ],
  });
  assert.deepEqual(pieces, [
    { type: 'text', text: 'Resposta' },
    { type: 'search', query: 'etholys' },
  ]);
});

test('explains a missing model without dumping the provider body', () => {
  const message = explainProviderFailure(404, '{"type":"not_found_error","message":"model: claude-x"}');
  assert.match(message, /não está disponível/);
  assert.equal(explainProviderFailure(402, 'credit balance is too low'), 'A conta da API não tem crédito para este pedido.');
});
