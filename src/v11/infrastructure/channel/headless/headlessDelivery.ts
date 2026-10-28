import type {
  DeliveryAck,
  EmitDeliveryNotificationInput,
  ResolveDeliveryMessageRefInput
} from "../../../shared/delivery/tmuxDeliveryContract.js";
import type { RefreshReviewerContextResult } from "../../../ports/reviewerContext.js";
import type { AgentPaneAdapter } from "../../../shared/agent/agentPaneAdapter.js";
import type { AgentName } from "../../../../contracts/kernel/agentIdentity.js";

export function emitDeliveryNotificationAck(
  input: EmitDeliveryNotificationInput
): Promise<DeliveryAck> {
  void input;
  return Promise.resolve({ status: "accepted", message: "accepted" });
}

import { basename, dirname, join } from "node:path";

function resolvePairflowDirFromSessionsPath(sessionsPath: string): string {
  const match = /^(.*[\\/]\.pairflow)(?:[\\/]|$)/u.exec(sessionsPath);
  if (match?.[1] !== undefined) {
    return match[1];
  }
  const runtimeDir = dirname(sessionsPath);
  if (basename(runtimeDir) === "runtime") {
    return join(dirname(runtimeDir), ".pairflow");
  }
  return join(runtimeDir, ".pairflow");
}

export function buildTranscriptFallbackRef(
  bubbleId: string,
  sessionsPath: string,
  messageId: string
): string {
  const pairflowDir = resolvePairflowDirFromSessionsPath(sessionsPath);
  const transcriptPath = join(pairflowDir, "bubbles", bubbleId, "transcript.ndjson");
  return `${transcriptPath}#${messageId}`;
}

export function resolveDeliveryMessageRef(input: ResolveDeliveryMessageRefInput): string {
  return (
    input.messageRef ??
    input.envelope.refs[0] ??
    buildTranscriptFallbackRef(input.bubbleId, input.sessionsPath, input.envelope.id)
  );
}

export function refreshReviewerContext(): Promise<RefreshReviewerContextResult> {
  // Headless supervisor manages reviewer context directly in the turn prompt.
  return Promise.resolve({ refreshed: true });
}

export function createDummyAgentPaneAdapter(name: AgentName = "dsh"): AgentPaneAdapter {
  return {
    name,
    waitForReady: () => Promise.resolve(true),
    clearSession: () => Promise.resolve(true),
    findLastPromptIndex: () => -1,
    hasVisiblePrompt: () => true,
    acceptTrustPrompt: () => Promise.resolve(true),
    isBusy: () => false,
    resolvePasteOptions: () => ({}),
    supportsConcurrentPanes: true,
    startupPromptDelivery: "cli_arg",
    trustPromptHandling: "none",
    postEmitInterruption: "none",
    startupPasteSettleMs: 0,
    minimalPastedGuidance: true,
    planWatchBackend: "none"
  };
}

