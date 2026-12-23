import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ANVIL_AGENT_TOOLS,
  ANVIL_PREVIEW_TOOLS,
  ANVIL_RUNNER_TOOLS,
} from '../../lib/lab-anvil/agent/tool-definitions';

describe('ANVIL_AGENT_TOOLS (LabAnvilFile fallback)', () => {
  it('exposes MVP tool names', () => {
    const names = ANVIL_AGENT_TOOLS.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'get_workspace_status',
      'grep_search',
      'list_dir',
      'read_file',
      'run_verify',
      'write_file',
    ]);
  });
});

describe('ANVIL_RUNNER_TOOLS (git workspace)', () => {
  it('exposes Claude-Code-style tools', () => {
    const names = ANVIL_RUNNER_TOOLS.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'delete_file',
      'edit_file',
      'get_workspace_status',
      'git_diff',
      'glob',
      'grep',
      'list_dir',
      'read_file',
      'run_command',
      'run_verify',
      'write_file',
    ]);
  });

  it('edit_file requires exact-replace fields', () => {
    const edit = ANVIL_RUNNER_TOOLS.find((t) => t.name === 'edit_file');
    assert.deepEqual(edit?.input_schema.required, ['path', 'old_string', 'new_string']);
  });
});

describe('ANVIL_PREVIEW_TOOLS (live preview, opt-in)', () => {
  it('exposes start/status/fetch', () => {
    assert.deepEqual(ANVIL_PREVIEW_TOOLS.map((t) => t.name).sort(), ['preview_fetch', 'preview_status', 'start_preview']);
    assert.deepEqual(ANVIL_PREVIEW_TOOLS.find((t) => t.name === 'preview_fetch')?.input_schema.required, ['path']);
  });
});

describe('all tool schemas', () => {
  it('are objects with descriptions and unique names', () => {
    for (const set of [ANVIL_AGENT_TOOLS, [...ANVIL_RUNNER_TOOLS, ...ANVIL_PREVIEW_TOOLS]]) {
      const names = new Set<string>();
      for (const t of set) {
        assert.equal(t.input_schema.type, 'object');
        assert.ok(t.description.length > 10);
        assert.ok(!names.has(t.name), `duplicate ${t.name}`);
        names.add(t.name);
      }
    }
  });
});
