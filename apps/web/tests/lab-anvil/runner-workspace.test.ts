import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  projectRepoUrl,
  sessionBranch,
  usesRunnerWorkspace,
} from '../../lib/lab-anvil/runner/workspace';

const saved = { url: process.env.ANVIL_RUNNER_URL, secret: process.env.ANVIL_RUNNER_SECRET };

afterEach(() => {
  process.env.ANVIL_RUNNER_URL = saved.url;
  process.env.ANVIL_RUNNER_SECRET = saved.secret;
  if (saved.url === undefined) delete process.env.ANVIL_RUNNER_URL;
  if (saved.secret === undefined) delete process.env.ANVIL_RUNNER_SECRET;
});

describe('usesRunnerWorkspace', () => {
  const monorepo = { workspaceKind: 'etholys_monorepo', relation: 'etholys_core', repoUrl: null };

  it('is off when runner env is missing', () => {
    delete process.env.ANVIL_RUNNER_URL;
    delete process.env.ANVIL_RUNNER_SECRET;
    assert.equal(usesRunnerWorkspace(monorepo), false);
  });

  it('is on for git workspaces only when configured', () => {
    process.env.ANVIL_RUNNER_URL = 'http://anvil-runner:8790';
    process.env.ANVIL_RUNNER_SECRET = 'x'.repeat(32);
    assert.equal(usesRunnerWorkspace(monorepo), true);
    assert.equal(usesRunnerWorkspace({ ...monorepo, workspaceKind: 'sandbox' }), false);
  });
});

describe('workspace naming', () => {
  it('uses anvil/<sessionId> branches', () => {
    assert.equal(sessionBranch('cmabc123'), 'anvil/cmabc123');
  });

  it('defaults etholys_core repo url', () => {
    assert.match(
      projectRepoUrl({ workspaceKind: 'etholys_monorepo', relation: 'etholys_core', repoUrl: null }),
      /github\.com\/etholys\/etholys/,
    );
  });
});
