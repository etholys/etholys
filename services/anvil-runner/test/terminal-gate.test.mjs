import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isPreviewNoise, rewriteLocation, rewriteSetCookie } from '../lib/gate.mjs';
import { RingBuffer, clampSize } from '../lib/terminal.mjs';

describe('preview cookies + redirects', () => {
  it('makes cookies partitioned cross-site over https', () => {
    assert.equal(
      rewriteSetCookie('next-auth.session-token=abc; Path=/; HttpOnly; SameSite=Lax', true),
      'next-auth.session-token=abc; Path=/; HttpOnly; Secure; SameSite=None; Partitioned',
    );
    assert.equal(rewriteSetCookie('a=1; Secure; Partitioned; SameSite=Strict', true), 'a=1; Secure; SameSite=None; Partitioned');
    assert.equal(rewriteSetCookie('a=1; SameSite=Lax', false), 'a=1; SameSite=Lax');
  });

  it('maps localhost redirects to the public origin', () => {
    const pub = 'https://pv.example.com';
    assert.equal(rewriteLocation('https://localhost:3101/login?x=1', pub, 3101), `${pub}/login?x=1`);
    assert.equal(rewriteLocation('http://127.0.0.1', pub, 3101), `${pub}/`);
    assert.equal(rewriteLocation('http://localhost:9999/x', pub, 3101), 'http://localhost:9999/x');
    assert.equal(rewriteLocation('/hub', pub, 3101), '/hub');
    assert.equal(rewriteLocation('https://evil.com/', pub, 3101), 'https://evil.com/');
  });

  it('filters offline noise but keeps app errors', () => {
    assert.ok(isPreviewNoise('Failed to fetch font from fonts.googleapis.com'));
    assert.ok(isPreviewNoise('    at Object.<anonymous> (x.js:1:1)'));
    assert.ok(isPreviewNoise('getaddrinfo EAI_AGAIN fonts.gstatic.com'));
    assert.ok(!isPreviewNoise("TypeError: Cannot read properties of undefined (reading 'id')"));
  });
});

describe('terminal helpers', () => {
  it('clamps terminal size', () => {
    assert.deepEqual(clampSize(1, 1), { cols: 20, rows: 5 });
    assert.deepEqual(clampSize(9999, 9999), { cols: 400, rows: 200 });
    assert.deepEqual(clampSize('abc', undefined), { cols: 120, rows: 30 });
  });

  it('ring buffer keeps the tail', () => {
    const rb = new RingBuffer(10);
    rb.push(Buffer.from('12345'));
    rb.push(Buffer.from('67890'));
    rb.push(Buffer.from('ab'));
    const s = rb.snapshot().toString();
    assert.ok(s.length <= 10);
    assert.ok(s.endsWith('67890ab'));
    const big = new RingBuffer(4);
    big.push(Buffer.from('abcdefgh'));
    assert.equal(big.snapshot().toString(), 'efgh');
  });
});
