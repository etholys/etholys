import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  applyStrReplace,
  isDeniedPath,
  isValidBranchName,
  parseGithubUrl,
  resolveInside,
} from '../lib/paths.mjs';

describe('isDeniedPath', () => {
  it('blocks secrets, git internals and node_modules', () => {
    for (const p of ['.env', 'apps/web/.env', 'apps/web/.env.production', '.git/config', 'a/node_modules/x.js', 'certs/server.key', 'x.pem', '.npmrc']) {
      assert.equal(isDeniedPath(p), true, p);
    }
  });
  it('allows normal source and env examples', () => {
    for (const p of ['apps/web/lib/a.ts', 'apps/web/.env.example', '.env.production.example', 'README.md', '.gitignore']) {
      assert.equal(isDeniedPath(p), false, p);
    }
  });
});

describe('resolveInside', () => {
  const root = path.resolve('/tmp/ws1');
  it('resolves relative and leading-slash paths inside root', () => {
    assert.equal(resolveInside(root, 'apps/web/a.ts').rel, 'apps/web/a.ts');
    assert.equal(resolveInside(root, '/apps/web/a.ts').rel, 'apps/web/a.ts');
    assert.equal(resolveInside(root, '.').rel, '.');
  });
  it('rejects traversal', () => {
    assert.throws(() => resolveInside(root, '../ws2/x'));
    assert.throws(() => resolveInside(root, 'a/../../etc/passwd'));
  });
});

describe('applyStrReplace', () => {
  it('replaces a unique match', () => {
    assert.deepEqual(applyStrReplace('a b c', 'b', 'X'), { content: 'a X c', replacements: 1 });
  });
  it('fails on missing or ambiguous match unless replace_all', () => {
    assert.throws(() => applyStrReplace('a b', 'z', 'y'), /not found/);
    assert.throws(() => applyStrReplace('b b', 'b', 'y'), /2 times/);
    assert.deepEqual(applyStrReplace('b b', 'b', 'y', true), { content: 'y y', replacements: 2 });
  });
  it('does not interpret $ patterns in replacement', () => {
    assert.equal(applyStrReplace('x', 'x', '$&$&').content, '$&$&');
  });
});

describe('git helpers', () => {
  it('parses github urls only', () => {
    assert.equal(parseGithubUrl('https://github.com/etholys/etholys').url, 'https://github.com/etholys/etholys.git');
    assert.equal(parseGithubUrl('https://github.com/etholys/etholys.git').key, 'etholys__etholys');
    assert.throws(() => parseGithubUrl('https://evil.com/etholys/etholys'));
    assert.throws(() => parseGithubUrl('https://x:tok@github.com/a/b'));
  });
  it('validates branch names', () => {
    assert.equal(isValidBranchName('anvil/abc123'), true);
    assert.equal(isValidBranchName('anvil/../main'), false);
    assert.equal(isValidBranchName('-rf'), false);
  });
});
