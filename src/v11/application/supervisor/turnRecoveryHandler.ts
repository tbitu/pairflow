import type { AgentRole } from "../../../contracts/kernel/agentIdentity.js";
import type { AgentChannelPort } from "../../ports/agentChannel.js";
import type { BubbleLogPipelinePort } from "../../ports/bubbleLogging.js";
import type {
  TurnOutcome,
  TurnSettlementInspector
} from "./turnSettlementInspector.js";

export interface NudgePrematureQuiescenceInput {
  bubbleId: string;
  worktreePath: string;
  repoPath?: string | undefined;
  sessionId: string;
  activeRole: AgentRole;
  round: number;
  handoffId: string;
  executionId: string;
  turnStartedAt: string;
  channel: AgentChannelPort;
  logPipeline: BubbleLogPipelinePort;
  settlementInspector: TurnSettlementInspector;
  initialOutcome: TurnOutcome;
}

export async function nudgePrematureQuiescence(
  input: NudgePrematureQuiescenceInput
): Promise<TurnOutcome> {
  let outcome = input.initialOutcome;
  for (let nudge = 1; nudge <= 2; nudge++) {
    await input.logPipeline.append({
      bubbleId: input.bubbleId,
      role: input.activeRole,
      round: input.round,
      kind: "lifecycle",
      message: `Agent became idle without emitting. Sending protocol nudge ${nudge}/2.`
    });

    const nudgePrompt = [
      `PAIRFLOW PROTOCOL DIRECTIVE: You completed your work response but did not execute 'pairflow agent emit'.`,
      `Every turn MUST conclude by calling 'pairflow agent emit' before ending your turn.`,
      `Active Authority for this turn:`,
      `--bubble-id ${input.bubbleId} --repo ${input.worktreePath} --handoff-id ${input.handoffId} --execution-id ${input.executionId}`,
      `Execute the appropriate 'pairflow agent emit' command now.`
    ].join("\n");

    try {
      await input.channel.prompt({ sessionId: input.sessionId, text: nudgePrompt });
      await input.channel.wait(input.sessionId);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      await input.logPipeline.append({
        bubbleId: input.bubbleId,
        role: input.activeRole,
        round: input.round,
        kind: "error",
        message: `Supervisor nudge failed: ${message}`
      });
      break;
    }

    outcome = await input.settlementInspector.inspectTurnOutcome({
      bubbleId: input.bubbleId,
      worktreePath: input.worktreePath,
      repoPath: input.repoPath,
      expectedRole: input.activeRole,
      expectedRound: input.round,
      handoffId: input.handoffId,
      executionId: input.executionId,
      turnStartedAt: input.turnStartedAt
    });

    if (outcome.kind !== "PREMATURE_QUIESCENCE") {
      break;
    }
  }
  return outcome;
}

export interface RetryRejectedEmitInput {
  bubbleId: string;
  worktreePath: string;
  repoPath?: string | undefined;
  sessionId: string;
  activeRole: AgentRole;
  round: number;
  handoffId: string;
  executionId: string;
  turnStartedAt: string;
  channel: AgentChannelPort;
  logPipeline: BubbleLogPipelinePort;
  settlementInspector: TurnSettlementInspector;
  rejection: TurnOutcome & { kind: "EMIT_REJECTED" };
}

export async function retryRejectedEmit(
  input: RetryRejectedEmitInput
): Promise<TurnOutcome> {
  await input.logPipeline.append({
    bubbleId: input.bubbleId,
    role: input.activeRole,
    round: input.round,
    kind: "lifecycle",
    message: `Emit rejected: ${input.rejection.errorReason}. Prompting for corrected retry.`
  });

  const retryPrompt = [
    `PAIRFLOW EMIT REJECTED: Your previous emit command failed:`,
    `Error: ${input.rejection.errorReason}`,
    `Fix: ${input.rejection.fixHint}`,
    `Authority: --bubble-id ${input.bubbleId} --repo ${input.worktreePath} --handoff-id ${input.handoffId} --execution-id ${input.executionId}`,
    `Apply the fix, correct the parameters, and re-run 'pairflow agent emit' now.`
  ].join("\n");

  try {
    await input.channel.prompt({ sessionId: input.sessionId, text: retryPrompt });
    await input.channel.wait(input.sessionId);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    await input.logPipeline.append({
      bubbleId: input.bubbleId,
      role: input.activeRole,
      round: input.round,
      kind: "error",
      message: `Supervisor emit retry prompt failed: ${message}`
    });
  }

  return input.settlementInspector.inspectTurnOutcome({
    bubbleId: input.bubbleId,
    worktreePath: input.worktreePath,
    repoPath: input.repoPath,
    expectedRole: input.activeRole,
    expectedRound: input.round,
    handoffId: input.handoffId,
    executionId: input.executionId,
    turnStartedAt: input.turnStartedAt
  });
}
