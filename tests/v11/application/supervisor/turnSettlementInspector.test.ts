import { describe, expect, it } from "vitest";

import type { LoadedStateSnapshot } from "../../../../src/v11/ports/stateSnapshots.js";
import type { ProtocolEnvelope } from "../../../../src/v11/shared/protocol/protocolEnvelopeContract.js";
import { TurnSettlementInspector } from "../../../../src/v11/application/supervisor/turnSettlementInspector.js";

describe("TurnSettlementInspector", () => {
  it("detects EMIT_SUCCESS when state rotates to the next role", async () => {
    const mockState: LoadedStateSnapshot = {
      fingerprint: "fp_123",
      state: {
        bubble_id: "b_01",
        state: "RUNNING",
        round: 1,
        active_role: "reviewer",
        active_agent: "dsh",
        execution_context: {
          active_role: "reviewer",
          awaited_output_type: "pass_result",
          handoff_id: "reviewer:b_01:round:1:attempt:1",
          execution_id: "exec_new_123",
          round: 1,
          started_at: "2026-10-28T10:00:00Z",
          deadline_at: "2026-10-28T10:30:00Z",
          attempt: 1
        }
      } as unknown as LoadedStateSnapshot["state"]
    };

    const mockEnvelope: ProtocolEnvelope = {
      id: "msg_01",
      bubble_id: "b_01",
      round: 1,
      type: "PASS",
      sender: "dsh",
      recipient: "dsh",
      ts: "2026-10-28T10:00:00Z",
      refs: [],
      payload: { summary: "Implemented change" }
    };

    const inspector = new TurnSettlementInspector({
      readStateSnapshot: () => Promise.resolve(mockState),
      readTranscriptEnvelopes: () => Promise.resolve([mockEnvelope])
    });

    const result = await inspector.inspectTurnOutcome({
      bubbleId: "b_01",
      worktreePath: "/tmp/worktree",
      expectedRole: "implementer",
      expectedRound: 1,
      handoffId: "implementer:b_01:round:1:attempt:1",
      executionId: "exec_old_123"
    });

    expect(result.kind).toBe("EMIT_SUCCESS");
    if (result.kind === "EMIT_SUCCESS") {
      expect(result.nextRole).toBe("reviewer");
      expect(result.nextRound).toBe(1);
      expect(result.isConverged).toBe(false);
      expect(result.isWaitingHuman).toBe(false);
      expect(result.lastEnvelope?.type).toBe("PASS");
    }
  });

  it("detects EMIT_SUCCESS when state transitions to READY_FOR_HUMAN_APPROVAL", async () => {
    const mockState: LoadedStateSnapshot = {
      fingerprint: "fp_456",
      state: {
        bubble_id: "b_01",
        state: "READY_FOR_HUMAN_APPROVAL",
        round: 2,
        active_role: "reviewer",
        active_agent: "dsh",
        execution_context: null
      } as unknown as LoadedStateSnapshot["state"]
    };

    const inspector = new TurnSettlementInspector({
      readStateSnapshot: () => Promise.resolve(mockState),
      readTranscriptEnvelopes: () => Promise.resolve([])
    });

    const result = await inspector.inspectTurnOutcome({
      bubbleId: "b_01",
      worktreePath: "/tmp/worktree",
      expectedRole: "reviewer",
      expectedRound: 2,
      handoffId: "reviewer:b_01:round:2:attempt:1",
      executionId: "exec_123"
    });

    expect(result.kind).toBe("EMIT_SUCCESS");
    if (result.kind === "EMIT_SUCCESS") {
      expect(result.isConverged).toBe(true);
      expect(result.nextRole).toBeNull();
    }
  });

  it("detects EMIT_SUCCESS when state transitions to WAITING_HUMAN", async () => {
    const mockState: LoadedStateSnapshot = {
      fingerprint: "fp_789",
      state: {
        bubble_id: "b_01",
        state: "WAITING_HUMAN",
        round: 1,
        active_role: "implementer",
        active_agent: "dsh",
        execution_context: null
      } as unknown as LoadedStateSnapshot["state"]
    };

    const inspector = new TurnSettlementInspector({
      readStateSnapshot: () => Promise.resolve(mockState),
      readTranscriptEnvelopes: () => Promise.resolve([])
    });

    const result = await inspector.inspectTurnOutcome({
      bubbleId: "b_01",
      worktreePath: "/tmp/worktree",
      expectedRole: "implementer",
      expectedRound: 1,
      handoffId: "implementer:b_01:round:1:attempt:1",
      executionId: "exec_123"
    });

    expect(result.kind).toBe("EMIT_SUCCESS");
    if (result.kind === "EMIT_SUCCESS") {
      expect(result.isWaitingHuman).toBe(true);
      expect(result.nextRole).toBeNull();
    }
  });

  it("detects EMIT_REJECTED with mapped fix hint when emit failed in ledger", async () => {
    const unrotatedState: LoadedStateSnapshot = {
      fingerprint: "fp_same",
      state: {
        bubble_id: "b_01",
        state: "RUNNING",
        round: 1,
        active_role: "reviewer",
        active_agent: "dsh",
        execution_context: {
          active_role: "reviewer",
          awaited_output_type: "pass_result",
          handoff_id: "reviewer:b_01:round:1:attempt:1",
          execution_id: "exec_123",
          round: 1,
          started_at: "2026-10-28T10:00:00Z",
          deadline_at: "2026-10-28T10:30:00Z",
          attempt: 1
        }
      } as unknown as LoadedStateSnapshot["state"]
    };

    const emitHistoryNdjson = [
      JSON.stringify({
        ts: "2026-10-28T10:05:00Z",
        bubble_id: "b_01",
        role: "reviewer",
        kind: "pass",
        status: "rejected",
        error_reason: "Reviewer PASS requires explicit findings declaration: use --finding <P0|P1|P2|P3:Title[|ref1,ref2]> (repeatable) or --no-findings.",
        args: ["--kind", "pass"]
      })
    ].join("\n");

    const inspector = new TurnSettlementInspector({
      readStateSnapshot: () => Promise.resolve(unrotatedState),
      readFile: () => Promise.resolve(emitHistoryNdjson)
    });

    const result = await inspector.inspectTurnOutcome({
      bubbleId: "b_01",
      worktreePath: "/tmp/worktree",
      expectedRole: "reviewer",
      expectedRound: 1,
      handoffId: "reviewer:b_01:round:1:attempt:1",
      executionId: "exec_123"
    });

    expect(result.kind).toBe("EMIT_REJECTED");
    if (result.kind === "EMIT_REJECTED") {
      expect(result.errorReason).toContain("Reviewer PASS requires explicit findings declaration");
      expect(result.fixHint).toContain("--no-findings");
    }
  });

  it("detects PREMATURE_QUIESCENCE when agent stopped without emit attempt", async () => {
    const unrotatedState: LoadedStateSnapshot = {
      fingerprint: "fp_same",
      state: {
        bubble_id: "b_01",
        state: "RUNNING",
        round: 1,
        active_role: "implementer",
        active_agent: "dsh",
        execution_context: {
          active_role: "implementer",
          awaited_output_type: "pass_result",
          handoff_id: "implementer:b_01:round:1:attempt:1",
          execution_id: "exec_123",
          round: 1,
          started_at: "2026-10-28T10:00:00Z",
          deadline_at: "2026-10-28T10:30:00Z",
          attempt: 1
        }
      } as unknown as LoadedStateSnapshot["state"]
    };

    const inspector = new TurnSettlementInspector({
      readStateSnapshot: () => Promise.resolve(unrotatedState),
      readFile: () => Promise.reject(new Error("ENOENT"))
    });

    const result = await inspector.inspectTurnOutcome({
      bubbleId: "b_01",
      worktreePath: "/tmp/worktree",
      expectedRole: "implementer",
      expectedRound: 1,
      handoffId: "implementer:b_01:round:1:attempt:1",
      executionId: "exec_123"
    });

    expect(result.kind).toBe("PREMATURE_QUIESCENCE");
    if (result.kind === "PREMATURE_QUIESCENCE") {
      expect(result.expectedRole).toBe("implementer");
      expect(result.handoffId).toBe("implementer:b_01:round:1:attempt:1");
      expect(result.executionId).toBe("exec_123");
    }
  });
});
