import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { safeCallbackPath } from '../../lib/auth/safe-callback-path';
import { isInternalApiPath, tokenMissingAccessClaims } from '../../lib/middleware-scope';
import { canMergeOpenPr, classifyGithubPull, prStateLabel } from '../../lib/lab-anvil/pr-state';

describe('safeCallbackPath', () => {
  it('keeps same-origin relative paths', () => {
    assert.equal(safeCallbackPath('/lab/anvil'), '/lab/anvil');
    assert.equal(safeCallbackPath('/hub?x=1'), '/hub?x=1');
  });
  it('rejects open redirects and login loops', () => {
    assert.equal(safeCallbackPath('https://evil.example/hub', 'https://app.etholys.com'), null);
    assert.equal(safeCallbackPath('//evil.example'), null);
    assert.equal(safeCallbackPath('/login'), null);
    assert.equal(safeCallbackPath('/login?callbackUrl=/hub'), null);
    assert.equal(safeCallbackPath('lab/anvil'), null);
  });
  it('accepts a same-origin absolute URL', () => {
    assert.equal(safeCallbackPath('https://app.etholys.com/lab/anvil?session=abc', 'https://app.etholys.com'), '/lab/anvil?session=abc');
  });
});

describe('middleware scope helpers', () => {
  it('exempts internal API routes', () => {
    assert.equal(isInternalApiPath('/api/internal/workspace-scope'), true);
    assert.equal(isInternalApiPath('/api/internal/system-license'), true);
    assert.equal(isInternalApiPath('/api/lab/anvil'), false);
  });
  it('detects tokens without access claims', () => {
    assert.equal(tokenMissingAccessClaims({}), true);
    assert.equal(tokenMissingAccessClaims({ workspaceAccessMode: 'full' }), false);
    assert.equal(tokenMissingAccessClaims({ platformAdmin: true }), false);
    assert.equal(tokenMissingAccessClaims(null), false);
  });
});

describe('PR state', () => {
  it('classifies GitHub pull payloads', () => {
    assert.equal(classifyGithubPull({ state: 'open', merged: false }), 'open');
    assert.equal(classifyGithubPull({ state: 'closed', merged: false }), 'closed');
    assert.equal(classifyGithubPull({ state: 'closed', merged: true }), 'merged');
    assert.equal(classifyGithubPull({ state: 'closed', merged_at: '2026-12-24T00:00:00Z' }), 'merged');
  });
  it('labels and merge eligibility', () => {
    assert.match(prStateLabel('closed', 'pt'), /fechada/);
    assert.equal(canMergeOpenPr('open'), true);
    assert.equal(canMergeOpenPr('closed'), false);
    assert.equal(canMergeOpenPr('merged'), false);
  });
});
