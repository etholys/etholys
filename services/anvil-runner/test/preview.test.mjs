import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCookies, safeNextPath, signGateToken, stripCookie, verifyGateToken } from '../lib/gate.mjs';
import { selectRelevantTests } from '../lib/tests-select.mjs';

const SECRET = 'x'.repeat(32);
// Same vector as apps/web/tests/lab-anvil/preview-gate.test.ts (web signs, preview verifies).
const VECTOR =
  'eyJ1IjoidXNlcjEiLCJzIjoic2VzczEyMyIsImsiOiJoIiwiZXhwIjoyMDAwMDAwMDAwfQ.T5ojEsguE24Fg6RxFprvO66XgtlKadvjn6mZZrDD_6c';

describe('gate tokens', () => {
  it('matches the cross-language vector', () => {
    assert.equal(signGateToken(SECRET, { u: 'user1', s: 'sess123', k: 'h', exp: 2000000000 }), VECTOR);
    assert.equal(verifyGateToken(SECRET, VECTOR, 'h', 1_900_000_000)?.s, 'sess123');
  });
  it('rejects wrong kind, expiry, secret and tampering', () => {
    assert.equal(verifyGateToken(SECRET, VECTOR, 'c', 1_900_000_000), null);
    assert.equal(verifyGateToken(SECRET, VECTOR, 'h', 2_000_000_001), null);
    assert.equal(verifyGateToken('y'.repeat(32), VECTOR, 'h', 1_900_000_000), null);
    const [body, mac] = VECTOR.split('.');
    assert.equal(verifyGateToken(SECRET, `${body}x.${mac}`, 'h', 1_900_000_000), null);
    assert.equal(verifyGateToken(SECRET, 'garbage', 'h'), null);
  });
  it('only allows relative next paths', () => {
    assert.equal(safeNextPath('/hub/lab?x=1'), '/hub/lab?x=1');
    assert.equal(safeNextPath('//evil.com'), '/');
    assert.equal(safeNextPath('https://evil.com'), '/');
    assert.equal(safeNextPath('/\\evil.com'), '/');
  });
  it('parses and strips cookies', () => {
    assert.deepEqual(parseCookies('a=1; __anvil_pv=tok; b=2'), { a: '1', __anvil_pv: 'tok', b: '2' });
    assert.equal(stripCookie('a=1; __anvil_pv=tok; b=2', '__anvil_pv'), 'a=1; b=2');
    assert.equal(stripCookie('__anvil_pv=tok', '__anvil_pv'), '');
  });
});

describe('selectRelevantTests', () => {
  const existing = [
    'tests/lab-anvil/messages.test.ts',
    'tests/lab-anvil/auto-model.test.ts',
    'tests/agents/evals.test.ts',
    'tests/billing/fees.test.ts',
  ];
  it('maps lib/<area> and app/api/<area> to tests/<area>', () => {
    assert.deepEqual(selectRelevantTests(['apps/web/lib/agents/x.ts'], existing), ['tests/agents/evals.test.ts']);
    assert.deepEqual(selectRelevantTests(['apps/web/app/api/billing/a/route.ts'], existing), ['tests/billing/fees.test.ts']);
    assert.deepEqual(selectRelevantTests(['apps/web/app/api/lab/anvil/x/route.ts'], existing), [
      'tests/lab-anvil/auto-model.test.ts',
      'tests/lab-anvil/messages.test.ts',
    ]);
  });
  it('runs changed test files and ignores unrelated paths', () => {
    assert.deepEqual(selectRelevantTests(['apps/web/tests/agents/evals.test.ts'], existing), ['tests/agents/evals.test.ts']);
    assert.deepEqual(selectRelevantTests(['apps/web/components/x.tsx', 'docs/a.md', 'apps/web/lib/none/a.ts'], existing), []);
  });
});
