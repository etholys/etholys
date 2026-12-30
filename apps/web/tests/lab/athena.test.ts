import test from 'node:test';
import assert from 'node:assert/strict';
import { escalateAthenaPick, routeAthenaTurn } from '../../lib/lab-athena/auto-route';
import { clampEffort, findAssistantModel, resolveChatModel, resolveModelChoice } from '../../lib/lab-athena/models';
import { anthropicCachedPayload, coalesceTurns, titleFromMessage, TURN_LIMITS } from '../../lib/lab-athena/prompt';
import {
  consumeAnthropicEvent,
  consumeGeminiChunk,
  explainProviderFailure,
  mergeAnthropicUsage,
  readGeminiUsage,
  type AnthropicUsage,
} from '../../lib/lab-athena/parse';
import { usageFromAnthropicResponse, usageFromGeminiMetadata } from '../../lib/llm-usage';
import { buildUsageReport, type UsageRow } from '../../lib/lab-athena/usage-report';
import {
  budgetState,
  capPicksForBudget,
  parseBudgetUsd,
  resolveMonthlyLimit,
} from '../../lib/lab-athena/budget';
import {
  anthropicBlocks,
  attachmentWeight,
  classifyAttachment,
  fitAttachments,
  geminiParts,
  pdfTextIsUsable,
} from '../../lib/lab-athena/attachments';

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

test('Claude usage merges message_start input with message_delta output and prices the cache', () => {
  const acc: AnthropicUsage = {};
  mergeAnthropicUsage(
    { type: 'message_start', message: { usage: { input_tokens: 200, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 500, output_tokens: 1 } } },
    acc,
  );
  mergeAnthropicUsage({ type: 'message_delta', usage: { output_tokens: 800, server_tool_use: { web_search_requests: 2 } } }, acc);
  mergeAnthropicUsage({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } }, acc);
  assert.deepEqual(acc, {
    input_tokens: 200,
    cache_read_input_tokens: 10_000,
    cache_creation_input_tokens: 500,
    output_tokens: 800,
    server_tool_use: { web_search_requests: 2 },
  });
  const snap = usageFromAnthropicResponse('claude-sonnet-5-5', acc);
  // 200×3 + 10000×0.3 + 500×3 + 800×15 por milhão + 2 pesquisas a $10/1000
  assert.equal(snap.estimatedCostUsd, 0.0371);
});

test('Gemini usage keeps the last chunk and bills thoughts as output', () => {
  assert.equal(readGeminiUsage({ candidates: [] }), undefined);
  const usage = readGeminiUsage({ usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 400, candidatesTokenCount: 100, thoughtsTokenCount: 50 } });
  const snap = usageFromGeminiMetadata('gemini-3.8-flash', usage);
  assert.equal(snap.inputTokens, 600);
  assert.equal(snap.cacheReadTokens, 400);
  assert.equal(snap.outputTokens, 150);
  assert.ok(snap.estimatedCostUsd < usageFromAnthropicResponse('claude-sonnet-5-5', { input_tokens: 1000, output_tokens: 150 }).estimatedCostUsd);
});

test('Claude payload marks the system and the last turn for caching', () => {
  const payload = anthropicCachedPayload('sys', [
    { role: 'user', content: 'a' },
    { role: 'assistant', content: 'b' },
    { role: 'user', content: 'c' },
  ]);
  assert.deepEqual(payload.system, [{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }]);
  assert.equal(payload.messages[0].content, 'a');
  assert.deepEqual(payload.messages[2].content, [{ type: 'text', text: 'c', cache_control: { type: 'ephemeral' } }]);
});

test('the current message is not cut at 20k and Gemini keeps longer history', () => {
  const doc = 'x'.repeat(60_000);
  const turns = coalesceTurns([
    { role: 'user', content: doc },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: doc },
  ]);
  assert.equal(turns[2].content.length, 60_000);
  assert.equal(turns[0].content.length, TURN_LIMITS.anthropic.historyChars);
  const gemini = coalesceTurns([{ role: 'user', content: doc }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'e?' }], TURN_LIMITS.gemini);
  assert.equal(gemini[0].content.length, 60_000);
});

test('history over the total budget drops the oldest exchanges and still starts with the person', () => {
  const big = 'y'.repeat(40_000);
  const history = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: big }));
  history.push({ role: 'user', content: 'última' });
  const turns = coalesceTurns(history);
  const total = turns.reduce((sum, turn) => sum + turn.content.length, 0);
  assert.ok(total <= TURN_LIMITS.anthropic.totalChars);
  assert.equal(turns[0].role, 'user');
  assert.equal(turns[turns.length - 1].content.endsWith('última'), true);
});

test('usage report sums by model, day and person, and compares with Sonnet', () => {
  const now = new Date('2026-12-23T15:00:00Z');
  const row = (over: Partial<UsageRow>): UsageRow => ({
    createdAt: now,
    modelId: 'claude-haiku-5-5',
    inputTokens: 1000,
    outputTokens: 500,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    webSearches: 0,
    costUsd: 0.0035,
    ownerId: 'u1',
    autoReason: 'quick',
    rating: null,
    replaced: false,
    ...over,
  });
  const report = buildUsageReport(
    [
      row({}),
      row({ modelId: 'claude-opus-5-5', costUsd: 0.2, ownerId: 'u2', autoReason: null, cacheReadTokens: 3000, rating: -1 }),
      row({ createdAt: new Date('2026-12-21T10:00:00Z') }),
      row({ createdAt: new Date('2026-11-01T10:00:00Z') }),
      row({ costUsd: null }),
    ],
    7,
    now,
  );
  assert.equal(report.totals.replies, 4);
  assert.equal(report.totals.autoReplies, 3);
  assert.equal(report.byModel[0].modelId, 'claude-opus-5-5');
  assert.equal(report.byModel[1].replies, 3);
  assert.equal(report.byDay.length, 7);
  assert.equal(report.byDay[6].day, '2026-12-23');
  assert.equal(report.byDay[6].replies, 2);
  assert.equal(report.byDay[4].replies, 1);
  assert.equal(report.byOwner[0].ownerId, 'u2');
  assert.equal(report.totals.cacheShare, 3000 / 7000);
  // Haiku sai mais barato que Sonnet; Opus mais caro. Poupança = baseline − real.
  assert.equal(report.totals.savedUsd, Math.round((report.totals.baselineCostUsd - report.totals.costUsd) * 1e6) / 1e6);
});

test('usage report counts ratings, redone replies and Auto profiles', () => {
  const now = new Date('2026-12-23T15:00:00Z');
  const base: UsageRow = {
    createdAt: now,
    modelId: 'claude-haiku-5-5',
    inputTokens: 100,
    outputTokens: 100,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    webSearches: 0,
    costUsd: 0.001,
    ownerId: 'u1',
    autoReason: 'quick',
    rating: null,
    replaced: false,
  };
  const report = buildUsageReport(
    [
      { ...base, rating: -1, replaced: true },
      { ...base, modelId: 'claude-sonnet-5-5', autoReason: 'retry', rating: 1 },
      { ...base, rating: 1 },
      { ...base, autoReason: null },
    ],
    7,
    now,
  );
  assert.equal(report.totals.up, 2);
  assert.equal(report.totals.down, 1);
  assert.equal(report.totals.redone, 1);
  assert.equal(report.totals.autoReplies, 2);
  const quick = report.byReason.find((row) => row.reason === 'quick')!;
  assert.deepEqual([quick.replies, quick.up, quick.down, quick.redone], [2, 1, 1, 1]);
  assert.equal(report.byReason.find((row) => row.reason === 'retry')!.up, 1);
});

test('a stronger model is one tier up, and nothing above Fable', () => {
  const ids = (modelId: string | null, providers = both) => escalateAthenaPick(modelId, providers).map((p) => p.model.id);
  assert.equal(ids('claude-haiku-5-5')[0], 'claude-sonnet-5-5');
  assert.equal(ids('gemini-3.8-flash')[0], 'claude-sonnet-5-5');
  assert.equal(ids('claude-sonnet-5-5')[0], 'claude-opus-5-5');
  assert.equal(ids('claude-opus-5-5')[0], 'claude-fable-5-2');
  assert.ok(!ids('claude-opus-5-5').includes('claude-opus-5-5'));
  assert.deepEqual(ids('claude-fable-5-2'), []);
  assert.equal(ids('claude-haiku-5-5', { anthropic: false, gemini: true })[0], 'gemini-4-hydrogen');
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

test('accepts attachments by extension and spots scanned PDFs', () => {
  assert.deepEqual(classifyAttachment('Relatório.PDF'), { kind: 'pdf', mimeType: 'application/pdf' });
  assert.equal(classifyAttachment('foto.jpeg')?.kind, 'image');
  assert.equal(classifyAttachment('contas.xlsx')?.kind, 'text');
  assert.equal(classifyAttachment('script.exe'), null);
  assert.equal(classifyAttachment('desenho.svg'), null);
  assert.equal(pdfTextIsUsable('x'.repeat(1200), 10), true);
  assert.equal(pdfTextIsUsable('Página 1 Página 2', 10), false);
});

test('keeps an attachment-only turn and sends files before the text', () => {
  const turns = coalesceTurns([
    { role: 'user', content: '', attachments: [{ kind: 'text', name: 'a.csv', text: 'x,y' }] },
    { role: 'assistant', content: 'Li o CSV.' },
    { role: 'user', content: 'E esta imagem?', attachments: [{ kind: 'image', name: 'p.png', mimeType: 'image/png', base64: 'AAAA' }] },
  ]);
  assert.equal(turns.length, 3);
  assert.equal(turns[0].attachments?.[0].name, 'a.csv');

  const blocks = anthropicBlocks(turns[2]);
  assert.equal(blocks[0].type, 'image');
  assert.deepEqual(blocks[1], { type: 'text', text: 'E esta imagem?' });

  const parts = geminiParts(turns[0]);
  assert.match(String(parts[0].text), /<anexo nome="a.csv">/);
});

test('drops the oldest attachments when the request gets too big', () => {
  const big = (name: string) => ({ kind: 'text' as const, name, text: 'x'.repeat(600) });
  const fitted = fitAttachments(
    [
      { role: 'user', content: 'antigo', attachments: [big('velho.txt')] },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'novo', attachments: [big('novo.txt')] },
    ],
    { textChars: 1000, binaryBytes: 1000 },
  );
  assert.equal(fitted[0].attachments?.[0].kind, 'omitted');
  assert.equal(fitted[2].attachments?.[0].kind, 'text');
  assert.match(String(anthropicBlocks(fitted[0])[0].text), /omitido/);
});

test('Auto weighs attachments: a long document goes to the long-context model', () => {
  const doc = [{ kind: 'text' as const, name: 'edital.pdf', text: 'y'.repeat(40_000) }];
  const route = routeAthenaTurn({
    content: 'Resume isto',
    extraChars: attachmentWeight(doc),
    webSearch: false,
    providers: { anthropic: true, gemini: true },
  });
  assert.equal(route.reason, 'longInput');
  assert.equal(attachmentWeight([{ kind: 'pdf', name: 's.pdf', mimeType: 'application/pdf', base64: '', pages: 3 }]), 6000);
});

test('monthly budget opens, warns at 80% and blocks at the cap', () => {
  assert.equal(resolveMonthlyLimit({ defaultMonthlyUsd: 20 }), 20);
  assert.equal(resolveMonthlyLimit({ defaultMonthlyUsd: 20, overrideMonthlyUsd: 5 }), 5);
  assert.equal(resolveMonthlyLimit({ defaultMonthlyUsd: 20, unlimited: true }), null);
  assert.equal(budgetState(3, null).status, 'open');
  assert.equal(budgetState(15.9, 20).status, 'open');
  assert.equal(budgetState(16, 20).status, 'near');
  assert.equal(budgetState(20, 20).status, 'over');
  assert.equal(budgetState(1, 0).status, 'over');
  assert.equal(parseBudgetUsd(12.345), 12.35);
  assert.equal(parseBudgetUsd(-1), undefined);
  assert.equal(parseBudgetUsd(null), null);
});

test('near the monthly cap, Auto drops Opus and Fable and lowers max effort', () => {
  const opus = findAssistantModel('claude-opus-5-5')!;
  const fable = findAssistantModel('claude-fable-5-2')!;
  const sonnet = findAssistantModel('claude-sonnet-5-5')!;
  const capped = capPicksForBudget(
    [
      { model: fable, effort: 'max' },
      { model: opus, effort: 'high' },
      { model: sonnet, effort: 'max' },
    ],
    [{ model: sonnet, effort: 'medium' }],
  );
  assert.deepEqual(
    capped.map((pick) => [pick.model.id, pick.effort]),
    [['claude-sonnet-5-5', 'high']],
  );
  const onlyHeavy = capPicksForBudget([{ model: fable, effort: 'high' }], [{ model: sonnet, effort: 'medium' }]);
  assert.equal(onlyHeavy[0].model.id, 'claude-sonnet-5-5');
});

test('explains a missing model without dumping the provider body', () => {
  const message = explainProviderFailure(404, '{"type":"not_found_error","message":"model: claude-x"}');
  assert.match(message, /não está disponível/);
  assert.equal(explainProviderFailure(402, 'credit balance is too low'), 'A conta da API não tem crédito para este pedido.');
});
