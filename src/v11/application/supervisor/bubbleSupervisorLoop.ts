import type { AgentRole } from "../../../contracts/kernel/agentIdentity.js";
import type { BubbleLogPipelinePort } from "../../ports/bubbleLogging.js";
import type { ReadStateSnapshotPort } from "../../ports/stateSnapshots.js";
import type { ReadTranscriptEnvelopesPort } from "../../ports/transcript.js";
import type { TurnOutcome } from "./turnSettlementInspector.js";
import { composeTurnPrompt } from "./turnPromptComposer.js";
import {
  evaluateLoopTerminalState,
  loadLastTranscriptEnvelope
} from "./bubbleSupervisorTypes.js";

export interface SupervisorLoopStepContext {
  bubbleId: string;
  repoPath: string;
  worktreePath: string;
  statePath: string;
  transcriptPath: string;
  currentRole: AgentRole;
  currentRound: number;
  readStateSnapshot: ReadStateSnapshotPort;
  readTranscriptEnvelopes: ReadTranscriptEnvelopesPort;
  logPipeline: BubbleLogPipelinePort;
  runTurnWithRetries: (input: {
    activeRole: AgentRole;
    round: number;
    handoffId: string;
    executionId: string;
    promptText: string;
  }) => Promise<TurnOutcome>;
  onContextSwitched: (role: AgentRole, round: number) => Promise<void>;
  escalateToWaitingHuman?: (input: {
    reason: string;
    role: AgentRole;
    round: number;
    outcome?: TurnOutcome | undefined;
  }) => Promise<void>;
}

export type SupervisorLoopStepResult =
  | { action: "continue"; outcome: TurnOutcome }
  | { action: "terminal"; outcome: TurnOutcome }
  | { action: "halt"; outcome?: TurnOutcome | undefined }
  | { action: "wait_kickoff" };

function describeTurnFailure(
  outcome: TurnOutcome,
  role: AgentRole,
  round: number
): string {
  if (outcome.kind === "PREMATURE_QUIESCENCE") {
    return `Agent became quiescent without emitting after protocol nudges (expected role: ${role}, round ${round}).`;
  }
  if (outcome.kind === "EMIT_REJECTED") {
    return `Agent emit was rejected and retries exhausted (${outcome.errorReason}).`;
  }
  return `Turn failed without valid handover (${outcome.kind}).`;
}

async function handleStepTurnFailure(
  ctx: SupervisorLoopStepContext,
  role: AgentRole,
  round: number,
  outcome: TurnOutcome
): Promise<SupervisorLoopStepResult> {
  const failureReason = describeTurnFailure(outcome, role, round);
  await ctx.logPipeline.append({
    bubbleId: ctx.bubbleId,
    role,
    round,
    kind: "lifecycle",
    message: `Supervisor: Turn ended without valid handover (kind=${outcome.kind}). Halting loop.`
  });

  if (ctx.escalateToWaitingHuman) {
    await ctx.escalateToWaitingHuman({
      reason: failureReason,
      role,
      round,
      outcome
    });
    return {
      action: "terminal",
      outcome
    };
  }

  return { action: "halt", outcome };
}

async function handleStepError(
  ctx: SupervisorLoopStepContext,
  err: unknown
): Promise<SupervisorLoopStepResult> {
  const message = err instanceof Error ? err.message : String(err);
  await ctx.logPipeline.append({
    bubbleId: ctx.bubbleId,
    role: ctx.currentRole,
    round: ctx.currentRound,
    kind: "error",
    message: `Supervisor loop step encountered unexpected error: ${message}`
  });
  const outcome: TurnOutcome = {
    kind: "TURN_ERROR",
    errorReason: message,
    expectedRole: ctx.currentRole,
    expectedRound: ctx.currentRound,
    handoffId: "",
    executionId: ""
  };
  if (ctx.escalateToWaitingHuman) {
    try {
      await ctx.escalateToWaitingHuman({
        reason: `Supervisor encountered error: ${message}`,
        role: ctx.currentRole,
        round: ctx.currentRound
      });
      return {
        action: "terminal",
        outcome
      };
    } catch {
      // Fall back to halt
    }
  }
  return {
    action: "halt",
    outcome
  };
}

export async function executeSupervisorLoopStep(
  ctx: SupervisorLoopStepContext,
  lastOutcome: TurnOutcome | undefined
): Promise<SupervisorLoopStepResult> {
  try {
    const loaded = await ctx.readStateSnapshot(ctx.statePath);
    const state = loaded.state;

    const terminal = evaluateLoopTerminalState({
      stateValue: state.state,
      round: state.round,
      lastOutcome
    });
    if (terminal !== null) {
      await ctx.logPipeline.append({
        bubbleId: ctx.bubbleId,
        role: ctx.currentRole,
        round: ctx.currentRound,
        kind: "lifecycle",
        message: `Supervisor: Bubble reached terminal state (${state.state}). Turn loop finished.`
      });
      return { action: "terminal", outcome: terminal };
    }

    if (state.state !== "RUNNING") {
      await ctx.logPipeline.append({
        bubbleId: ctx.bubbleId,
        role: ctx.currentRole,
        round: ctx.currentRound,
        kind: "lifecycle",
        message: `Supervisor: State is ${state.state}. Halting loop.`
      });
      return { action: "halt", outcome: lastOutcome };
    }

    if (state.execution_context === null) {
      await ctx.logPipeline.append({
        bubbleId: ctx.bubbleId,
        role: ctx.currentRole,
        round: ctx.currentRound,
        kind: "lifecycle",
        message: `Supervisor: Bubble is RUNNING, awaiting execution context activation (kickoff). Waiting...`
      });
      return { action: "wait_kickoff" };
    }

    const execCtx = state.execution_context;
    await ctx.onContextSwitched(execCtx.active_role, execCtx.round);

    const lastEnvelope = await loadLastTranscriptEnvelope(
      ctx.readTranscriptEnvelopes,
      ctx.transcriptPath
    );
    const promptText = composeTurnPrompt({
      bubbleId: ctx.bubbleId,
      worktreePath: ctx.worktreePath,
      activeRole: execCtx.active_role,
      round: execCtx.round,
      handoffId: execCtx.handoff_id,
      executionId: execCtx.execution_id,
      lastEnvelope
    });

    const outcome = await ctx.runTurnWithRetries({
      activeRole: execCtx.active_role,
      round: execCtx.round,
      handoffId: execCtx.handoff_id,
      executionId: execCtx.execution_id,
      promptText
    });

    if (outcome.kind === "EMIT_SUCCESS") {
      await ctx.logPipeline.append({
        bubbleId: ctx.bubbleId,
        role: execCtx.active_role,
        round: execCtx.round,
        kind: "lifecycle",
        message: `Role ${execCtx.active_role} completed turn successfully.`
      });

      if (outcome.isConverged || outcome.isWaitingHuman) {
        return { action: "terminal", outcome };
      }
      return { action: "continue", outcome };
    }

    return await handleStepTurnFailure(
      ctx,
      execCtx.active_role,
      execCtx.round,
      outcome
    );
  } catch (err: unknown) {
    return await handleStepError(ctx, err);
  }
}
