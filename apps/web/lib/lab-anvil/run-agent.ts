import { runAnvilAgentLoop } from './agent/run-loop';

/** Entrada única do chat ANVIL — loop multi-turn com tools Anthropic. */
export async function runAnvilAgentTurn(opts: {
  sessionId: string;
  userMessage: string;
  userId: string;
  /** `auto` ou id Anthropic (ex. claude-sonnet-4-6) */
  modelSelection?: string;
  isOwner?: boolean;
}) {
  return runAnvilAgentLoop(opts);
}