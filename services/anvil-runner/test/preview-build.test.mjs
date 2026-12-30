import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { acquireHeavy, heavyHolder, prodBuildActive } from '../lib/heavy-lock.mjs';
import { buildProgress, countRsyncChanges, isDocsOnlyChange, nextCacheDirName, parseBuildLine, rsyncChangedPaths, stripAnsi, tunedNextConfig, upstreamHostHeaders } from '../lib/preview-build.mjs';

const require = createRequire(import.meta.url);

describe('next build progress', () => {
  it('follows the build steps and static page counts', () => {
    const b = { step: 'sync' };
    assert.equal(parseBuildLine('   Creating an optimized production build ...', b), true);
    assert.equal(b.step, 'compile');
    assert.equal(parseBuildLine(' ✓ Compiled successfully', b), true);
    assert.equal(b.step, 'collect');
    parseBuildLine('   Generating static pages (12/48)', b);
    assert.deepEqual([b.step, b.pages.done, b.pages.total], ['static', 12, 48]);
    parseBuildLine(' ✓ Generating static pages (48/48)', b);
    assert.equal(b.pages.done, 48);
    parseBuildLine('   Finalizing page optimization ...', b);
    assert.equal(b.step, 'finalize');
    assert.equal(parseBuildLine('random line', b), false);
  });
  it('parses coloured output once ANSI codes are stripped', () => {
    const b = { step: 'compile' };
    const raw = '\x1b[32m\x1b[1m✓\x1b[22m\x1b[39m Compiled\x1b[0m successfully';
    assert.equal(stripAnsi(raw), '✓ Compiled successfully');
    assert.equal(parseBuildLine(stripAnsi(raw), b), true);
    assert.equal(b.step, 'collect');
  });
  it('sends the local Host upstream only for next start', () => {
    assert.deepEqual(upstreamHostHeaders('build', 'preview.example.io', 3101), {
      host: '127.0.0.1:3101',
      'x-forwarded-host': 'preview.example.io',
    });
    assert.deepEqual(upstreamHostHeaders('dev', 'preview.example.io', 3101), { host: 'preview.example.io' });
  });
  it('estimates progress and ETA from the expected duration', () => {
    const now = 1_000_000;
    const compiling = buildProgress({ step: 'compile', startedAt: now - 60_000, expectedSec: 240 }, now);
    assert.equal(compiling.elapsedSec, 60);
    assert.equal(compiling.etaSec, 180);
    assert.equal(compiling.progress, 0.25);
    const pages = buildProgress({ step: 'static', pages: { done: 24, total: 48 }, startedAt: now - 200_000, expectedSec: 240 }, now);
    assert.ok(pages.progress > 0.9 && pages.progress < 0.95);
    assert.ok(pages.etaSec >= 5 && pages.etaSec <= 40);
    assert.equal(buildProgress({ step: 'compile', startedAt: now - 500_000, expectedSec: 240 }, now).overdue, true);
    assert.equal(buildProgress({ step: 'waiting', startedAt: null, expectedSec: 300 }).progress, 0);
  });
  it('counts changed files in rsync itemize output', () => {
    const out = ['cd+++++++++ app/new/', '>f+++++++++ app/new/page.tsx', '>fc.t...... lib/a.ts', '*deleting   lib/old.ts', '*deleting   lib/gone/', '.d..t...... app/'].join('\n');
    assert.equal(countRsyncChanges(out), 3);
    assert.equal(countRsyncChanges(''), 0);
    assert.deepEqual(rsyncChangedPaths(out), ['app/new/page.tsx', 'lib/a.ts', 'lib/old.ts']);
  });
  it('treats markdown-only rsync diffs as skippable for next build', () => {
    assert.equal(isDocsOnlyChange(['README.md', 'docs/architecture/lab-anvil.md']), true);
    assert.equal(isDocsOnlyChange(['app/hub/page.tsx']), false);
    assert.equal(isDocsOnlyChange([]), false);
    assert.equal(nextCacheDirName('github.com/etholys/etholys'), 'github.com_etholys_etholys');
  });
  it('wraps the workspace next.config with low-memory build settings', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anvil-cfg-'));
    fs.writeFileSync(path.join(dir, 'next.config.anvil-base.js'), "module.exports = { distDir: '.next', experimental: { serverComponentsExternalPackages: ['x'] } };");
    fs.writeFileSync(path.join(dir, 'next.config.js'), tunedNextConfig());
    const cfg = require(path.join(dir, 'next.config.js'));
    assert.equal(cfg.distDir, '.next');
    assert.equal(cfg.outputFileTracing, false);
    assert.deepEqual(cfg.experimental.serverComponentsExternalPackages, ['x']);
    assert.equal(cfg.experimental.cpus, 1);
    assert.equal(cfg.experimental.webpackBuildWorker, true);
  });
});

describe('heavy-work lock', () => {
  it('serialises holders and yields to a production build flag', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anvil-lock-'));
    const release = await acquireHeavy(data, { kind: 'verify', owner: 'test', label: 'ws1' });
    assert.equal(heavyHolder(data).kind, 'verify');
    const waits = [];
    const second = acquireHeavy(data, { kind: 'preview-build', owner: 'test' }, { pollMs: 20, onWait: (w) => waits.push(w) });
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(waits.some((w) => /waiting for verify/.test(w)));
    fs.writeFileSync(path.join(data, 'locks', 'prod-web-build'), 'x');
    assert.equal(prodBuildActive(data), true);
    release();
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(waits.some((w) => /production deploy/.test(w)));
    fs.rmSync(path.join(data, 'locks', 'prod-web-build'));
    const release2 = await second;
    assert.equal(heavyHolder(data).kind, 'preview-build');
    release2();
    assert.equal(heavyHolder(data), null);
  });
  it('ignores stale production flags and can be cancelled', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anvil-lock-'));
    fs.mkdirSync(path.join(data, 'locks'));
    const flag = path.join(data, 'locks', 'prod-web-build');
    fs.writeFileSync(flag, 'x');
    const old = new Date(Date.now() - 50 * 60_000);
    fs.utimesSync(flag, old, old);
    assert.equal(prodBuildActive(data), false);
    const release = await acquireHeavy(data, { kind: 'verify', owner: 't' });
    const ac = new AbortController();
    const p = acquireHeavy(data, { kind: 'verify', owner: 't2' }, { pollMs: 20, signal: ac.signal });
    ac.abort();
    await assert.rejects(p, /cancelled/);
    release();
  });
});

describe('offline Google Fonts mock', () => {
  it('returns a fallback @font-face for any fonts.googleapis.com URL', () => {
    process.env.ANVIL_PREVIEW_FONTS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'anvil-fonts-'));
    const mock = require('../preview-fonts.cjs');
    const url = 'https://fonts.googleapis.com/css2?family=Figtree:wght@300..900&display=swap';
    const css = mock[url];
    assert.match(css, /font-family: 'Figtree'/);
    assert.match(css, /font-weight: 300 900/);
    assert.equal(mock.then, undefined);
    assert.match(fs.readFileSync(path.join(process.env.ANVIL_PREVIEW_FONTS_DIR, 'missing.txt'), 'utf8'), /Figtree/);
    fs.writeFileSync(path.join(process.env.ANVIL_PREVIEW_FONTS_DIR, `${mock.fontKey(url)}.css`), '@font-face{font-family:Cached}');
    assert.equal(mock[url], '@font-face{font-family:Cached}');
  });
});
