import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { handshakeToken, previewOpenUrl, signGateToken } from '../../lib/lab-anvil/preview-live/gate-token';
import {
  beginAgentTurn,
  endAgentTurn,
  isAgentTurnRunning,
  stopAgentTurn,
} from '../../lib/lab-anvil/agent/abort-registry';

const SECRET = 'x'.repeat(32);
// Same vector as services/anvil-runner/test/preview.test.mjs (the preview container verifies it).
const VECTOR =
  'eyJ1IjoidXNlcjEiLCJzIjoic2VzczEyMyIsImsiOiJoIiwiZXhwIjoyMDAwMDAwMDAwfQ.T5ojEsguE24Fg6RxFprvO66XgtlKadvjn6mZZrDD_6c';

describe('live preview gate tokens', () => {
  it('matches the runner (preview.mjs) format', () => {
    assert.equal(signGateToken(SECRET, { u: 'user1', s: 'sess123', k: 'h', exp: 2000000000 }), VECTOR);
    assert.equal(handshakeToken(SECRET, 'user1', 'sess123', 100, 1999999900), VECTOR);
  });
  it('builds a gate URL with a safe next path', () => {
    const url = previewOpenUrl('https://preview.example/', 'tok', '/hub?x=1');
    assert.equal(url, 'https://preview.example/__anvil_gate?t=tok&next=%2Fhub%3Fx%3D1');
    assert.ok(previewOpenUrl('https://p', 'tok', '//evil.com').endsWith('next=%2F'));
  });
});

describe('agent stop registry', () => {
  it('aborts the running turn of a session', () => {
    const ctrl = beginAgentTurn('s1');
    assert.equal(isAgentTurnRunning('s1'), true);
    assert.equal(stopAgentTurn('s1'), true);
    assert.equal(ctrl.signal.aborted, true);
    assert.equal(stopAgentTurn('s1'), false);
  });
  it('a new turn supersedes the previous one; ending a stale turn keeps the new one', () => {
    const a = beginAgentTurn('s2');
    const b = beginAgentTurn('s2');
    assert.equal(a.signal.aborted, true);
    endAgentTurn('s2', a);
    assert.equal(isAgentTurnRunning('s2'), true);
    endAgentTurn('s2', b);
    assert.equal(isAgentTurnRunning('s2'), false);
  });
});
