import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { AgentRole } from "../../../contracts/kernel/agentIdentity.js";
import type { ProtocolEnvelope } from "../../shared/protocol/protocolEnvelopeContract.js";
import { buildEmitFailureFix } from "../../shared/actorProtocol/emitFailureGuidance.js";
import type { ReadStateSnapshotPort } from "../../ports/stateSnapshots.js";
import type { ReadTranscriptEnvelopesPort } from "../../ports/transcript.js";

const defaultReadTranscriptEnvelopes: ReadTranscriptEnvelopesPort = () => Promise.resolve([]);

export interface InspectTurnOutcomeInput {
  bubbleId: string;
  worktreePath: string;
  repoPath?: string | undefined;
  expectedRole: AgentRole;
  expectedRound: number;
  handoffId: string;
  executionId: string;
  turnStartedAt?: string | undefined;
}

export type TurnOutcome =
  | {
      kind: "EMIT_SUCCESS";
      status: "RUNNING" | "READY_FOR_HUMAN_APPROVAL" | "WAITING_HUMAN" | "CANCELLED";
      nextRole: AgentRole | null;
      nextRound: number;
      isConverged: boolean;
      isWaitingHuman: boolean;
      lastEnvelope?: ProtocolEnvelope | undefined;
    }
  | {
      kind: "EMIT_REJECTED";
      errorReason: string;
      fixHint: string;
      args: string[];
    }
  | {
      kind: "PREMATURE_QUIESCENCE";
      expectedRole: AgentRole;
      expectedRound: number;
      handoffId: string;
      executionId: string;
    }
  | {
      kind: "TURN_ERROR";
      errorReason: string;
      expectedRole: AgentRole;
      expectedRound: number;
      handoffId: string;
      executionId: string;
    };

export interface TurnSettlementInspectorDependencies {
  readStateSnapshot: ReadStateSnapshotPort;
  readTranscriptEnvelopes?: ReadTranscriptEnvelopesPort | undefined;
  readFile?: ((path: string, encoding: "utf-8") => Promise<string>) | undefined;
}

interface EmitHistoryEntry {
  ts?: string;
  bubble_id?: string | null;
  role?: string | null;
  kind?: string | null;
  status?: "success" | "rejected";
  error_reason?: string;
  args?: string[];
}

export class TurnSettlementInspector {
  private readonly readStateSnapshot: ReadStateSnapshotPort;
  private readonly readTranscriptEnvelopes: ReadTranscriptEnvelopesPort;
  private readonly readFileFn: (path: string, encoding: "utf-8") => Promise<string>;

  constructor(dependencies: TurnSettlementInspectorDependencies) {
    this.readStateSnapshot = dependencies.readStateSnapshot;
    this.readTranscriptEnvelopes =
      dependencies.readTranscriptEnvelopes ?? defaultReadTranscriptEnvelopes;
    this.readFileFn = dependencies.readFile ?? readFile;
  }

  async inspectTurnOutcome(input: InspectTurnOutcomeInput): Promise<TurnOutcome> {
    const baseDir = input.repoPath ?? input.worktreePath;
    const statePath = join(
      baseDir,
      ".pairflow",
      "bubbles",
      input.bubbleId,
      "state.json"
    );
    const transcriptPath = join(
      baseDir,
      ".pairflow",
      "bubbles",
      input.bubbleId,
      "transcript.ndjson"
    );

    const loadedState = await this.readStateSnapshot(statePath);
    const state = loadedState.state;

    // Check if the state transitioned to convergence or waiting for human
    if (state.state === "READY_FOR_HUMAN_APPROVAL") {
      const lastEnvelope = await this.loadLastTranscriptEnvelope(transcriptPath);
      return {
        kind: "EMIT_SUCCESS",
        status: "READY_FOR_HUMAN_APPROVAL",
        nextRole: null,
        nextRound: state.round,
        isConverged: true,
        isWaitingHuman: false,
        ...(lastEnvelope !== undefined ? { lastEnvelope } : {})
      };
    }

    if (state.state === "WAITING_HUMAN") {
      const lastEnvelope = await this.loadLastTranscriptEnvelope(transcriptPath);
      return {
        kind: "EMIT_SUCCESS",
        status: "WAITING_HUMAN",
        nextRole: null,
        nextRound: state.round,
        isConverged: false,
        isWaitingHuman: true,
        ...(lastEnvelope !== undefined ? { lastEnvelope } : {})
      };
    }

    // Check if running state has rotated execution context
    const execCtx = state.execution_context;
    const hasRotated =
      execCtx !== null
      && (execCtx.handoff_id !== input.handoffId
        || execCtx.execution_id !== input.executionId
        || execCtx.active_role !== input.expectedRole
        || execCtx.round !== input.expectedRound);

    if (hasRotated && execCtx !== null) {
      const lastEnvelope = await this.loadLastTranscriptEnvelope(transcriptPath);
      return {
        kind: "EMIT_SUCCESS",
        status: "RUNNING",
        nextRole: execCtx.active_role,
        nextRound: execCtx.round,
        isConverged: false,
        isWaitingHuman: false,
        ...(lastEnvelope !== undefined ? { lastEnvelope } : {})
      };
    }

    // State did not rotate: check if emit attempt was rejected
    const emitHistoryPath = join(
      baseDir,
      ".pairflow",
      "bubbles",
      input.bubbleId,
      "emit-history.ndjson"
    );

    const rejectedAttempt = await this.loadLatestRejectedEmitAttempt(
      emitHistoryPath,
      input.expectedRole,
      input.turnStartedAt
    );

    if (rejectedAttempt !== undefined) {
      const errorReason = rejectedAttempt.error_reason ?? "Unknown emit rejection error";
      const fixHint =
        buildEmitFailureFix(errorReason)
        ?? "Rebuild the command from 'pairflow agent emit --help' with active authority tokens.";
      return {
        kind: "EMIT_REJECTED",
        errorReason,
        fixHint,
        args: rejectedAttempt.args ?? []
      };
    }

    // Agent turn settled without any emit attempt
    return {
      kind: "PREMATURE_QUIESCENCE",
      expectedRole: input.expectedRole,
      expectedRound: input.expectedRound,
      handoffId: input.handoffId,
      executionId: input.executionId
    };
  }

  private async loadLastTranscriptEnvelope(
    transcriptPath: string
  ): Promise<ProtocolEnvelope | undefined> {
    try {
      const envelopes = await this.readTranscriptEnvelopes(transcriptPath, {
        allowMissing: true,
        toleratePartialFinalLine: true
      });
      return envelopes[envelopes.length - 1];
    } catch {
      return undefined;
    }
  }

  private async loadLatestRejectedEmitAttempt(
    emitHistoryPath: string,
    expectedRole: string,
    turnStartedAt?: string
  ): Promise<EmitHistoryEntry | undefined> {
    try {
      const raw = await this.readFileFn(emitHistoryPath, "utf-8");
      const lines = raw.trim().split("\n").filter((line) => line.trim().length > 0);
      const startTimeMs =
        turnStartedAt !== undefined ? Date.parse(turnStartedAt) : Number.NEGATIVE_INFINITY;

      // Scan backwards from newest entry
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (!line) continue;
        try {
          const entry = JSON.parse(line) as EmitHistoryEntry;
          if (entry.role && entry.role !== expectedRole) {
            continue;
          }
          if (entry.ts && Number.isFinite(startTimeMs)) {
            const entryTimeMs = Date.parse(entry.ts);
            if (entryTimeMs < startTimeMs) {
              break;
            }
          }
          if (entry.status === "rejected") {
            return entry;
          }
        } catch {
          // Ignore unparseable line
        }
      }
      return undefined;
    } catch {
      return undefined;
    }
  }
}
