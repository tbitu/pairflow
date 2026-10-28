import { join } from "node:path";

import type { AgentRole } from "../../../../contracts/kernel/agentIdentity.js";
import type { BubbleConfig } from "../../../shared/config/bubbleConfigTypes.js";
import type { BubbleLogPipelinePort } from "../../../ports/bubbleLogging.js";
import type {
  ReadStateSnapshotPort,
  WriteStateSnapshotPort
} from "../../../ports/stateSnapshots.js";
import type { AppendProtocolEnvelopePort } from "../../../ports/transcript.js";
import type { EmitBubbleNotificationPort } from "../../../ports/notifications.js";
import { getBubblePaths } from "../../../shared/bubble/bubblePaths.js";
import { applyStateTransition } from "../../../domain/state/machine.js";

export interface SupervisorEscalationMutationInput {
  bubbleId: string;
  repoPath?: string | undefined;
  role: AgentRole;
  round: number;
  reason: string;
  bubbleConfig?: BubbleConfig | undefined;
  readStateSnapshot: ReadStateSnapshotPort;
  writeStateSnapshot?: WriteStateSnapshotPort | undefined;
  appendProtocolEnvelope?: AppendProtocolEnvelopePort | undefined;
  emitNotification?: EmitBubbleNotificationPort | undefined;
  logPipeline: BubbleLogPipelinePort;
}

export async function executeSupervisorEscalationMutation(
  input: SupervisorEscalationMutationInput
): Promise<void> {
  if (!input.writeStateSnapshot || !input.appendProtocolEnvelope) {
    return;
  }

  const repoPath = input.repoPath ?? process.cwd();
  const paths = getBubblePaths(repoPath, input.bubbleId);
  const lockPath = join(paths.locksDir, `${input.bubbleId}.lock`);
  const question = `Supervisor turn halted for ${input.role} in round ${input.round}: ${input.reason} Please inspect and reply with \`pairflow bubble reply\` to resume.`;
  const now = new Date();
  const nowIso = now.toISOString();

  try {
    await input.appendProtocolEnvelope({
      transcriptPath: paths.transcriptPath,
      mirrorPaths: [paths.inboxPath],
      lockPath,
      now,
      envelope: {
        bubble_id: input.bubbleId,
        sender: "orchestrator",
        recipient: "human",
        type: "HUMAN_QUESTION",
        round: input.round,
        payload: { question },
        refs: []
      }
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    await input.logPipeline.append({
      bubbleId: input.bubbleId,
      role: input.role,
      round: input.round,
      kind: "error",
      message: `Failed to append HUMAN_QUESTION on supervisor halt: ${msg}`
    });
  }

  try {
    const loaded = await input.readStateSnapshot(paths.statePath);
    const nextState = applyStateTransition(loaded.state, {
      to: "WAITING_HUMAN",
      lastCommandAt: nowIso
    });
    await input.writeStateSnapshot(paths.statePath, nextState, {
      expectedFingerprint: loaded.fingerprint,
      expectedState: "RUNNING"
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    await input.logPipeline.append({
      bubbleId: input.bubbleId,
      role: input.role,
      round: input.round,
      kind: "error",
      message: `Failed to transition state to WAITING_HUMAN on supervisor halt: ${msg}`
    });
  }

  if (input.bubbleConfig && input.emitNotification) {
    try {
      await input.emitNotification(input.bubbleConfig, "waiting-human");
    } catch {
      // Best effort
    }
  }
}
