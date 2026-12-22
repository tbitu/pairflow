import type { AgentName } from "../../../contracts/kernel/agentIdentity.js";
import { getAgentRuntimeProfile } from "../agent/agentRuntimeProfiles.js";

/**
 * Determine whether a startup prompt should be submitted via tmux paste.
 *
 * dsh receives its startup prompt through CLI arguments (`--prompt`) and does
 * not need tmux-based startup prompt submission.
 */
export function shouldSubmitStartupPrompt(
  agentName: AgentName,
  startupPrompt: string | undefined
): boolean {
  if (
    getAgentRuntimeProfile(agentName).startupPromptDelivery !== "tmux_paste"
  ) {
    return false;
  }
  return (startupPrompt?.trim().length ?? 0) > 0;
}
