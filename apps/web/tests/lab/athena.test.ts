import test from 'node:test';
import assert from 'node:assert/strict';
import { routeAthenaTurn } from '../../lib/lab-athena/auto-route';
import { clampEffort, findAssistantModel, resolveChatModel, resolveModelChoice } from '../../lib/lab-athena/models';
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

const both = { anthropic: true, gemini: true };

function route(content: string, extra: Partial<Parameters<typeof routeAthenaTurn>[0]> = {}) {
  return routeAthenaTurn({ content, webSearch: false, providers: both, ...extra });
}

test('auto is stored as auto, not resolved to a catalog model', () => {
  assert.deepEqual(resolveChatModel('auto', 'max'), { modelId: 'auto', effort: 'medium' });
  assert.equal(resolveChatModel('gemini-4-carbon', 'max').effort, 'high');
});

test('auto sends greetings and light edits to the cheap tier', () => {
  assert.equal(route('obrigado!').model.id, 'claude-haiku-5-5');
  assert.equal(route('Traduz para inglês: bom dia a todos').reason, 'quick');
  assert.equal(route('Traduz para inglês: bom dia a todos').effort, 'low');
});

test('auto sends current facts with web search to Gemini Flash', () => {
  const choice = route('Quais as últimas notícias sobre crédito de carbono no Brasil?', { webSearch: true });
  assert.equal(choice.reason, 'current');
  assert.equal(choice.model.id, 'gemini-3.8-flash');
});

test('auto escalates code, analysis and heavy reasoning', () => {
  assert.equal(route('Porque é que este código dá erro? ```ts\nconst a = b()\n```').model.id, 'claude-opus-5-5');
  assert.equal(route('```py\nprint(1)\n```').reason, 'code');
  const analysis = route(
    'Analisa a estratégia de entrada no mercado chileno para a nossa incubadora, compara com o Peru e recomenda prioridades para 2027, considerando riscos regulatórios, custo de equipa local e parceiros possíveis em cada país.',
  );
  assert.equal(analysis.reason, 'reasoning');
  assert.equal(analysis.model.id, 'claude-opus-5-5');
  const heavy = route('Pensa com calma e faz uma análise profunda dos riscos deste modelo de negócio.');
  assert.equal(heavy.model.id, 'claude-fable-5-2');
});

test('auto writes long text with Sonnet and long pasted input with Gemini', () => {
  assert.equal(route('Redige uma proposta para o edital do BNDES sobre agricultura regenerativa').reason, 'writing');
  const long = route(`Resume isto:\n${'texto '.repeat(4000)}`);
  assert.equal(long.reason, 'longInput');
  assert.equal(long.model.id, 'gemini-4-hydrogen');
});

test('auto keeps the previous model on a short follow-up, but never Fable again', () => {
  const opus = findAssistantModel('claude-opus-5-5')!;
  const fable = findAssistantModel('claude-fable-5-2')!;
  assert.equal(route('e no caso do Peru?', { previous: { model: opus, effort: 'high' } }).model.id, 'claude-opus-5-5');
  assert.equal(route('e no caso do Peru?', { previous: { model: fable, effort: 'high' } }).model.id, 'claude-opus-5-5');
});

test('auto only picks providers with a key and lists fallbacks', () => {
  const choice = route('obrigado', { providers: { anthropic: false, gemini: true } });
  assert.equal(choice.model.provider, 'gemini');
  assert.ok(choice.fallbacks.every((item) => item.model.provider === 'gemini'));
  assert.ok(route('Redige um email curto ao parceiro').fallbacks.length >= 1);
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
