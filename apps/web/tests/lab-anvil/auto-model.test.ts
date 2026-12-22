import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyAnvilTaskTier,
  pickAnvilModelForTurn,
  ANVIL_MODEL_AUTO,
} from '../../lib/lab-anvil/agent/auto-model';

const base = {
  iteration: 0,
  modelSelection: ANVIL_MODEL_AUTO,
  recentToolNames: [] as string[],
  verifyFailedRecently: false,
  writeAttemptsWithoutVerifyOk: 0,
};

describe('ANVIL auto-model', () => {
  it('uses haiku for short questions', () => {
    const r = pickAnvilModelForTurn({ ...base, userMessage: 'Como funciona o auto-model?' });
    assert.equal(r.auto, true);
    assert.equal(r.model, 'claude-haiku-4-5');
  });

  it('uses sonnet for implement requests', () => {
    const { tier } = classifyAnvilTaskTier({ ...base, userMessage: 'Implementa um botão de copy no header' });
    assert.equal(tier, 'standard');
  });

  it('keeps sonnet while exploring for a write task (no haiku downgrade)', () => {
    const r = pickAnvilModelForTurn({
      ...base,
      userMessage: 'Adiciona um botão de copy no header',
      iteration: 3,
      recentToolNames: ['grep', 'read_file', 'glob'],
    });
    assert.equal(r.tier, 'standard');
  });

  it('treats edit_file as a write tool', () => {
    const { tier } = classifyAnvilTaskTier({
      ...base,
      userMessage: 'ok',
      iteration: 2,
      recentToolNames: ['edit_file'],
    });
    assert.equal(tier, 'standard');
  });

  it('escalates after verify failure', () => {
    const r = pickAnvilModelForTurn({
      ...base,
      userMessage: 'Corrige o erro de typecheck',
      iteration: 2,
      recentToolNames: ['run_verify', 'edit_file'],
      verifyFailedRecently: true,
    });
    assert.notEqual(r.tier, 'fast');
    assert.match(r.model, /sonnet|opus/);
  });

  it('only forces opus on very long loops', () => {
    const mid = pickAnvilModelForTurn({ ...base, userMessage: 'Adiciona campo', iteration: 10 });
    assert.equal(mid.tier, 'standard');
    const late = pickAnvilModelForTurn({ ...base, userMessage: 'Adiciona campo', iteration: 25 });
    assert.equal(late.tier, 'strong');
  });

  it('respects fixed model', () => {
    const r = pickAnvilModelForTurn({ ...base, userMessage: 'hi', modelSelection: 'claude-opus-4-6' });
    assert.equal(r.auto, false);
    assert.equal(r.model, 'claude-opus-4-6');
  });
});
