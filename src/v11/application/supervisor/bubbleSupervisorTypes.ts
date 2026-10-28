import type {
  AgentRole,
  BubbleAgentsConfig
} from "../../../contracts/kernel/agentIdentity.js";
import { resolveRoleModel } from "../../../contracts/kernel/agentIdentity.js";
import type { AgentChannelPort } from "../../ports/agentChannel.js";
import type { BubbleLogPipelinePort } from "../../ports/bubbleLogging.js";
import type {
  ReadStateSnapshotPort,
  WriteStateSnapshotPort
} from "../../ports/stateSnapshots.js";
import type {
  AppendProtocolEnvelopePort,
  ReadTranscriptEnvelopesPort
} from "../../ports/transcript.js";
import type { EmitBubbleNotificationPort } from "../../ports/notifications.js";
import type { BubbleConfig } from "../../shared/config/bubbleConfigTypes.js";
import {
  resolveDshModelSelection,
  type DshModelSelection
} from "../../shared/command/agentCommand.js";
import type { TurnSettlementInspector, TurnOutcome } from "./turnSettlementInspector.js";
import type { ProtocolEnvelope } from "../../shared/protocol/protocolEnvelopeContract.js";

export class BubbleSupervisorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BubbleSupervisorError";
  }
}

export interface BubbleSupervisorHeartbeat {
  timestamp: string;
  bubbleId: string;
  role: AgentRole;
  round: number;
  step: number;
  status: "running" | "idle" | "stopped";
  model?: string | undefined;
}

export interface BubbleSupervisorOptions {
  channel: AgentChannelPort;
  logPipeline: BubbleLogPipelinePort;
  worktreePath: string;
  repoPath?: string | undefined;
  provider?: string | undefined;
  model?: string | undefined;
  patchFilePath?: string | undefined;
  agentsConfig?: BubbleAgentsConfig | undefined;
  bubbleConfig?: BubbleConfig | undefined;
  roleModels?: Partial<Record<AgentRole, string>> | undefined;
  settlementInspector?: TurnSettlementInspector | undefined;
  readStateSnapshot?: ReadStateSnapshotPort | undefined;
  readTranscriptEnvelopes?: ReadTranscriptEnvelopesPort | undefined;
  writeStateSnapshot?: WriteStateSnapshotPort | undefined;
  appendProtocolEnvelope?: AppendProtocolEnvelopePort | undefined;
  emitNotification?: EmitBubbleNotificationPort | undefined;
}

export function resolveSupervisorRoleModel(input: {
  role: AgentRole;
  fallbackModel: string;
  agentsConfig?: BubbleAgentsConfig | undefined;
  roleModels?: Partial<Record<AgentRole, string>> | undefined;
  modelOverride?: string | undefined;
}): DshModelSelection {
  if (input.modelOverride !== undefined && input.modelOverride.trim().length > 0) {
    return resolveDshModelSelection(input.modelOverride);
  }
  const configured =
    input.roleModels?.[input.role] ??
    (input.agentsConfig !== undefined
      ? resolveRoleModel(input.agentsConfig, input.role)
      : undefined);
  return resolveDshModelSelection(configured ?? input.fallbackModel);
}

export async function loadLastTranscriptEnvelope(
  readTranscriptEnvelopes: ReadTranscriptEnvelopesPort,
  transcriptPath: string
): Promise<ProtocolEnvelope | undefined> {
  try {
    const envelopes = await readTranscriptEnvelopes(transcriptPath, {
      allowMissing: true,
      toleratePartialFinalLine: true
    });
    return envelopes[envelopes.length - 1];
  } catch {
    return undefined;
  }
}

export function evaluateLoopTerminalState(input: {
  stateValue: string;
  round: number;
  lastOutcome?: TurnOutcome | undefined;
}): TurnOutcome | null {
  if (input.stateValue === "READY_FOR_HUMAN_APPROVAL") {
    return input.lastOutcome ?? {
      kind: "EMIT_SUCCESS",
      status: "READY_FOR_HUMAN_APPROVAL",
      nextRole: null,
      nextRound: input.round,
      isConverged: true,
      isWaitingHuman: false
    };
  }

  if (input.stateValue === "WAITING_HUMAN") {
    return input.lastOutcome ?? {
      kind: "EMIT_SUCCESS",
      status: "WAITING_HUMAN",
      nextRole: null,
      nextRound: input.round,
      isConverged: false,
      isWaitingHuman: true
    };
  }

  return null;
}
