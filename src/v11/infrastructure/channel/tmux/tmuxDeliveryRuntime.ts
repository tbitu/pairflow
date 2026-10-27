import type { readRuntimeSessionsRegistry } from "../../executor/sessionRuntime/runtimeSessionsRegistry.js";
import { resolveRuntimeSessionWorkspaceAuthority } from "../../../shared/runtimeSessionWorkspaceAuthority.js";
import type { AgentName } from "../../../../contracts/kernel/agentIdentity.js";
import type {
  DeliveryAck,
  DeliveryAckReasonCode,
  DeliveryFailureReason,
  DeliveryTargetReasonCode
} from "../../../shared/delivery/tmuxDeliveryContract.js";
import { confirmTmuxPaneMarkerSubmission } from "./tmuxPaneMarkerConfirmation.js";
import { sendAndSubmitTmuxPaneMessage } from "./tmuxPaneWrite.js";
import { waitForAgentPaneReady, waitForAgentPaneIdle } from "./tmuxPaneReadiness.js";
import { resolveAgentPaneAdapter } from "./agentPaneAdapters.js";
import {
  isAgentNameRegistered
} from "../../../shared/agent/agentRuntimeProfiles.js";
import { StartupStrategy } from "../../../shared/delivery/unifiedDeliveryOrchestrator.js";
import type { TmuxRunner } from "../../../ports/tmuxSessions.js";

export interface DeliverySessionContext {
  sessionName?: string;
  workspacePath?: string;
}

export async function readDeliverySessionContext(input: {
  bubbleId: string;
  sessionsPath: string;
  readSessions: typeof readRuntimeSessionsRegistry;
}): Promise<DeliverySessionContext> {
  const sessions = await input.readSessions(input.sessionsPath, {
    allowMissing: true
  });
  const record = sessions[input.bubbleId];
  const workspaceAuthority = resolveRuntimeSessionWorkspaceAuthority({
    runtimeSessionRecord: record
  });
  return {
    ...(record?.tmuxSessionName !== undefined
      ? { sessionName: record.tmuxSessionName }
      : {}),
    ...(workspaceAuthority.status === "resolved"
      ? { workspacePath: workspaceAuthority.authority.workspacePath }
      : {})
  };
}

function resolveDeliveryAckReasonCode(
  reason: DeliveryFailureReason
): DeliveryAckReasonCode {
  switch (reason) {
    case "no_runtime_session":
    case "registry_read_failed":
      return "DELIVERY_ACK_RUNTIME_SESSION_UNAVAILABLE";
    case "unsupported_recipient":
      return "DELIVERY_ACK_TARGET_UNSUPPORTED";
    case "delivery_unconfirmed":
    case "pane_busy":
    case "command_failed":
      return "DELIVERY_ACK_REJECTED";
  }
}

export function createRejectedDeliveryAck(input: {
  reason: DeliveryFailureReason;
  message: string;
  deliveryTargetReasonCode?: DeliveryTargetReasonCode;
  sessionName?: string;
  targetPaneIndex?: number;
}): DeliveryAck {
  return {
    status: "rejected",
    ...(input.sessionName !== undefined ? { sessionName: input.sessionName } : {}),
    ...(input.targetPaneIndex !== undefined ? { targetPaneIndex: input.targetPaneIndex } : {}),
    message: input.message,
    reason: input.reason,
    reason_code: resolveDeliveryAckReasonCode(input.reason),
    ...(input.deliveryTargetReasonCode !== undefined
      ? { deliveryTargetReasonCode: input.deliveryTargetReasonCode }
      : {})
  };
}

export function createAcceptedDeliveryAck(input: {
  message: string;
  sessionName: string;
  targetPaneIndex: number;
  deliveryTargetReasonCode?: DeliveryTargetReasonCode;
}): DeliveryAck {
  return {
    status: "accepted",
    sessionName: input.sessionName,
    targetPaneIndex: input.targetPaneIndex,
    message: input.message,
    ...(input.deliveryTargetReasonCode !== undefined
      ? { deliveryTargetReasonCode: input.deliveryTargetReasonCode }
      : {})
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface TmuxDeliveryTimingOptions {
  sleepForDelayMs?: (delayMs: number) => Promise<void>;
  submitDelayMs?: number;
  markerSettleDelayMs?: number;
  markerRetryDelayMs?: number;
  /** Idle-gate tuning for handoff delivery (see waitForAgentPaneIdle). */
  idleWaitAttempts?: number;
  idleWaitRetryDelayMs?: number;
  /** Skip the busy/idle gate entirely (used by panic-style recovery paths). Defaults to false in production. */
  skipIdleWait?: boolean;
}

export async function ensureAgentPaneReady(input: {
  runner: TmuxRunner;
  targetPane: string;
  expectedPaneAgent?: AgentName | undefined;
  respawnExpectedPaneAgent?: (() => Promise<void>) | undefined;
  sleepForDelayMs?: ((delayMs: number) => Promise<void>) | undefined;
  forceRespawn?: boolean | undefined;
}): Promise<boolean> {
  const quickProbe = await waitForAgentPaneReady(input.expectedPaneAgent, {
    runner: input.runner, targetPane: input.targetPane, attempts: 3, retryDelayMs: 300,
    ...(input.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.sleepForDelayMs } : {})
  });

  if (quickProbe) {
    if (input.forceRespawn) {
      const paneAgent = resolveAgentPaneAdapter(input.expectedPaneAgent);
      await paneAgent.clearSession(input.runner, input.targetPane, {
        ...(input.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.sleepForDelayMs } : {})
      });
    }
    return true;
  }

  if (input.respawnExpectedPaneAgent === undefined) {
    return false;
  }

  await input.respawnExpectedPaneAgent();
  return await waitForAgentPaneReady(input.expectedPaneAgent, {
    runner: input.runner, targetPane: input.targetPane, attempts: 90,
    ...(input.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.sleepForDelayMs } : {})
  });
}

async function ensureLiveSessionOrRespawn(input: {
  runner: TmuxRunner;
  targetPane: string;
  expectedPaneAgent: AgentName | undefined;
  convergencePolicy?: "respawn" | "assume_running" | undefined;
  strategy?: StartupStrategy | undefined;
  respawnExpectedPaneAgent?: (() => Promise<void>) | undefined;
  sleepForDelayMs?: ((delayMs: number) => Promise<void>) | undefined;
  hasInitialDelay?: boolean | undefined;
}): Promise<{ ok: boolean; isLiveSession: boolean; promptEmbeddedInRespawn: boolean }> {
  // Unregistered/legacy agents are treated as always-running (no readiness
  // probe, no respawn), preserving pre-reasonix delivery behavior.
  if (
    input.expectedPaneAgent === undefined
    || !isAgentNameRegistered(input.expectedPaneAgent)
  ) {
    return { ok: true, isLiveSession: false, promptEmbeddedInRespawn: false };
  }

  // When initial delay is present (e.g. from an out-of-band context refresh or warm-up),
  // the pane was already freshly respawned and warmed up without the handoff prompt.
  // Treat as fresh (not a reused persistent session that needs clearSession), while
  // still delivering the handoff prompt via executeDeliveryHandoff.
  if (input.hasInitialDelay) {
    const ready = await waitForAgentPaneReady(input.expectedPaneAgent, {
      runner: input.runner,
      targetPane: input.targetPane,
      attempts: 90,
      retryDelayMs: 300,
      ...(input.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.sleepForDelayMs } : {})
    });
    return { ok: ready, isLiveSession: false, promptEmbeddedInRespawn: false };
  }

  const isUpfrontCli = input.strategy === StartupStrategy.UpfrontCli;
  const shouldRespawnForUpfrontCli =
    isUpfrontCli
    && input.convergencePolicy !== "assume_running"
    && input.respawnExpectedPaneAgent !== undefined;

  if (shouldRespawnForUpfrontCli) {
    await input.respawnExpectedPaneAgent!();
    const ready = await waitForAgentPaneReady(input.expectedPaneAgent, {
      runner: input.runner,
      targetPane: input.targetPane,
      attempts: 90,
      retryDelayMs: 300,
      ...(input.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.sleepForDelayMs } : {})
    });
    return { ok: ready, isLiveSession: false, promptEmbeddedInRespawn: true };
  }

  const isLive = await waitForAgentPaneReady(input.expectedPaneAgent, {
    runner: input.runner,
    targetPane: input.targetPane,
    attempts: 3,
    retryDelayMs: 300,
    ...(input.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.sleepForDelayMs } : {})
  });

  if (isLive) {
    return { ok: true, isLiveSession: true, promptEmbeddedInRespawn: false };
  }

  if (input.respawnExpectedPaneAgent === undefined) {
    return { ok: false, isLiveSession: false, promptEmbeddedInRespawn: false };
  }

  await input.respawnExpectedPaneAgent();
  const ready = await waitForAgentPaneReady(input.expectedPaneAgent, {
    runner: input.runner,
    targetPane: input.targetPane,
    attempts: 90,
    ...(input.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.sleepForDelayMs } : {})
  });

  return { ok: ready, isLiveSession: false, promptEmbeddedInRespawn: isUpfrontCli };
}

/**
 * Accept any first-run trust prompt, deliver the handoff message via send-keys,
 * and confirm the marker was submitted. No `/clear` before delivery: opencode
 * opens a confirmation gate that swallows the handover, and reasonix queues it
 * as a literal message.
 */
export async function deliverHandoffMessage(input: {
  runner: TmuxRunner;
  targetPane: string;
  message: string;
  envelopeId: string;
  expectedPaneAgent: AgentName | undefined;
  deliveryAttempts?: number | undefined;
  timing?: TmuxDeliveryTimingOptions | undefined;
  startupPasteSettleMs?: number | undefined;
  requireSuccess?: boolean | undefined;
}): Promise<boolean> {
  const paneAgent = resolveAgentPaneAdapter(input.expectedPaneAgent);
  if (paneAgent.trustPromptHandling === "dsh") {
    await paneAgent.acceptTrustPrompt(input.runner, input.targetPane).catch(() => undefined);
  }

  await sendAndSubmitTmuxPaneMessage(input.runner, input.targetPane, input.message, {
    requireSuccess: input.requireSuccess ?? true,
    ...paneAgent.resolvePasteOptions(),
    ...(input.timing?.submitDelayMs !== undefined ? { submitDelayMs: input.timing.submitDelayMs } : {}),
    ...(input.timing?.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.timing.sleepForDelayMs } : {}),
    ...(input.startupPasteSettleMs !== undefined && input.startupPasteSettleMs > 0
      ? { settleMs: input.startupPasteSettleMs } : {})
  });

  return confirmTmuxPaneMarkerSubmission({
    runner: input.runner, targetPane: input.targetPane, marker: input.envelopeId, paneAgent,
    ...(input.deliveryAttempts !== undefined ? { attempts: input.deliveryAttempts } : {}),
    ...(input.timing?.markerSettleDelayMs !== undefined ? { settleDelayMs: input.timing.markerSettleDelayMs } : {}),
    ...(input.timing?.markerRetryDelayMs !== undefined ? { retryDelayMs: input.timing.markerRetryDelayMs } : {}),
    ...(input.timing?.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.timing.sleepForDelayMs } : {})
  });
}

async function ensureAgentPaneIdle(input: {
  expectedPaneAgent: AgentName | undefined;
  runner: TmuxRunner;
  targetPane: string;
  timing?: TmuxDeliveryTimingOptions | undefined;
}): Promise<boolean> {
  const skipIdleWait =
    process.env.VITEST === "skip-idle-wait"
    || input.timing?.skipIdleWait === true;
  if (skipIdleWait) {
    return true;
  }
  return waitForAgentPaneIdle(input.expectedPaneAgent, {
    runner: input.runner, targetPane: input.targetPane,
    ...(input.timing?.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.timing.sleepForDelayMs } : {}),
    ...(input.timing?.idleWaitAttempts !== undefined ? { attempts: input.timing.idleWaitAttempts } : {}),
    ...(input.timing?.idleWaitRetryDelayMs !== undefined ? { retryDelayMs: input.timing.idleWaitRetryDelayMs } : {})
  });
}

async function executeDeliveryHandoff(input: {
  runner: TmuxRunner;
  targetPane: string;
  message: string;
  envelopeId: string;
  expectedPaneAgent: AgentName | undefined;
  paneAgent: ReturnType<typeof resolveAgentPaneAdapter>;
  strategy?: StartupStrategy | undefined;
  isLiveSession: boolean;
  promptEmbeddedInRespawn?: boolean | undefined;
  deliveryAttempts?: number | undefined;
  timing?: TmuxDeliveryTimingOptions | undefined;
}): Promise<boolean> {
  const isUpfrontCliFresh =
    input.strategy === StartupStrategy.UpfrontCli && input.promptEmbeddedInRespawn === true;
  if (isUpfrontCliFresh && input.paneAgent.trustPromptHandling === "dsh") {
    await input.paneAgent.acceptTrustPrompt(input.runner, input.targetPane).catch(() => undefined);
  }

  if (isUpfrontCliFresh) {
    return confirmTmuxPaneMarkerSubmission({
      runner: input.runner, targetPane: input.targetPane, marker: input.envelopeId, paneAgent: input.paneAgent,
      ...(input.deliveryAttempts !== undefined ? { attempts: input.deliveryAttempts } : {}),
      ...(input.timing?.markerSettleDelayMs !== undefined ? { settleDelayMs: input.timing.markerSettleDelayMs } : {}),
      ...(input.timing?.markerRetryDelayMs !== undefined ? { retryDelayMs: input.timing.markerRetryDelayMs } : {}),
      ...(input.timing?.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.timing.sleepForDelayMs } : {})
    });
  }

  return deliverHandoffMessage({
    runner: input.runner, targetPane: input.targetPane, message: input.message, envelopeId: input.envelopeId,
    expectedPaneAgent: input.expectedPaneAgent, deliveryAttempts: input.deliveryAttempts, timing: input.timing,
    startupPasteSettleMs: !input.isLiveSession ? input.paneAgent.startupPasteSettleMs : undefined
  });
}

export async function attemptTmuxDelivery(input: {
  runner: TmuxRunner;
  targetPane: string;
  envelopeId: string;
  message: string;
  initialDelayMs?: number | undefined;
  deliveryAttempts?: number | undefined;
  sessionName: string;
  targetPaneIndex: number;
  expectedPaneAgent?: AgentName | undefined;
  convergencePolicy?: "respawn" | "assume_running" | undefined;
  strategy?: StartupStrategy | undefined;
  respawnExpectedPaneAgent?: (() => Promise<void>) | undefined;
  deliveryTargetReasonCode?: DeliveryTargetReasonCode | undefined;
  timing?: TmuxDeliveryTimingOptions | undefined;
}): Promise<DeliveryAck> {
  try {
    const hasInitialDelay = (input.initialDelayMs ?? 0) > 0;
    if (hasInitialDelay) {
      const sleepForDelayMs = input.timing?.sleepForDelayMs ?? sleep;
      await sleepForDelayMs(input.initialDelayMs as number);
    }

    const { ok: paneReady, isLiveSession, promptEmbeddedInRespawn } = await ensureLiveSessionOrRespawn({
      runner: input.runner,
      targetPane: input.targetPane,
      expectedPaneAgent: input.expectedPaneAgent,
      convergencePolicy: input.convergencePolicy,
      strategy: input.strategy,
      respawnExpectedPaneAgent: input.respawnExpectedPaneAgent,
      sleepForDelayMs: input.timing?.sleepForDelayMs,
      hasInitialDelay
    });

    const ackOptions = buildAckOptions(input);

    if (!paneReady) {
      console.error(
        `[tmux delivery] pane not ready for target_pane=${input.targetPane} envelope=${input.envelopeId}; handoff not delivered.`
      );
      return createRejectedDeliveryAck({ reason: "command_failed", message: input.message, ...ackOptions });
    }

    const paneIdle = await ensureAgentPaneIdle({
      expectedPaneAgent: input.expectedPaneAgent,
      runner: input.runner,
      targetPane: input.targetPane,
      timing: input.timing
    });
    if (!paneIdle) {
      console.error(
        `[tmux delivery] pane still busy for target_pane=${input.targetPane} envelope=${input.envelopeId}; handoff not delivered.`
      );
      return createRejectedDeliveryAck({ reason: "pane_busy", message: input.message, ...ackOptions });
    }

    const paneAgent = resolveAgentPaneAdapter(input.expectedPaneAgent);

    if (isLiveSession && input.convergencePolicy !== "assume_running") {
      const cleared = await paneAgent.clearSession(input.runner, input.targetPane, {
        ...(input.timing?.sleepForDelayMs !== undefined ? { sleepForDelayMs: input.timing.sleepForDelayMs } : {})
      });
      if (!cleared) {
        console.warn(
          `[tmux delivery] clearSession did not confirm prompt readiness for target_pane=${input.targetPane} envelope=${input.envelopeId}; proceeding with delivery.`
        );
      }
    }

    const confirmed = await executeDeliveryHandoff({
      runner: input.runner,
      targetPane: input.targetPane,
      message: input.message,
      envelopeId: input.envelopeId,
      expectedPaneAgent: input.expectedPaneAgent,
      paneAgent,
      strategy: input.strategy,
      isLiveSession,
      promptEmbeddedInRespawn,
      deliveryAttempts: input.deliveryAttempts,
      timing: input.timing
    });

    if (confirmed) {
      return createAcceptedDeliveryAck({
        message: input.message,
        ...ackOptions
      });
    }

    console.error(
      `[tmux delivery] handoff unconfirmed for target_pane=${input.targetPane} envelope=${input.envelopeId}; marker never observed as submitted.`
    );
    return createRejectedDeliveryAck({
      reason: "delivery_unconfirmed",
      message: input.message,
      ...ackOptions
    });
  } catch (error) {
    console.error(
      `[tmux delivery] handoff failed for target_pane=${input.targetPane} envelope=${input.envelopeId}: ${error instanceof Error ? error.message : String(error)}`
    );
    return createRejectedDeliveryAck({
      reason: "command_failed",
      message: input.message,
      ...buildAckOptions(input)
    });
  }
}

function buildAckOptions(input: {
  sessionName: string;
  targetPaneIndex: number;
  deliveryTargetReasonCode?: DeliveryTargetReasonCode | undefined;
}) {
  if (input.deliveryTargetReasonCode !== undefined) {
    return {
      sessionName: input.sessionName,
      targetPaneIndex: input.targetPaneIndex,
      deliveryTargetReasonCode: input.deliveryTargetReasonCode
    };
  }
  return {
    sessionName: input.sessionName,
    targetPaneIndex: input.targetPaneIndex
  };
}
