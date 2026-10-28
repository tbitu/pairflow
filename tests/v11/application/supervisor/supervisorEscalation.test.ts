import { describe, expect, it, vi } from "vitest";

import type { LoadedStateSnapshot } from "../../../../src/v11/ports/stateSnapshots.js";
import type { BubbleStateSnapshot } from "../../../../src/v11/domain/state/snapshot/bubbleStateSnapshot.js";
import type { ProtocolMessageType } from "../../../../src/contracts/kernel/protocol.js";
import type {
  AppendProtocolEnvelopeInput,
  AppendProtocolEnvelopePort,
  AppendProtocolEnvelopeResult
} from "../../../../src/v11/ports/transcript.js";
import type {
  ProtocolEnvelopeDraft,
  ProtocolEnvelope
} from "../../../../src/v11/shared/protocol/protocolEnvelopeContract.js";
import type { TurnOutcome } from "../../../../src/v11/application/supervisor/turnSettlementInspector.js";
import { executeSupervisorLoopStep } from "../../../../src/v11/application/supervisor/bubbleSupervisorLoop.js";
import { BubbleSupervisor } from "../../../../src/v11/application/supervisor/bubbleSupervisor.js";
import { buildDshCordisPatchYaml } from "../../../../src/v11/shared/command/agentCommand.js";

describe("buildDshCordisPatchYaml compaction & dynamic context", () => {
  it("generates dynamic contextWindow and compaction-basic config at or just before context window", () => {
    const yaml = buildDshCordisPatchYaml("lmstudio/pairflow-implementer", {
      contextWindow: 196608
    });
    expect(yaml).toContain("contextWindow: 196608");
    expect(yaml).toContain("- id: compaction-basic");
    expect(yaml).toContain("thresholdRatio: 0.85");
    expect(yaml).toContain("headroomTokens: 4096");
    expect(yaml).toContain('id: "pairflow-implementer"');
    expect(yaml).toContain('id: "pairflow-reviewer"');
    expect(yaml).toContain('id: "pairflow-meta-reviewer"');
    expect(yaml).not.toContain("262144");
  });
});

describe("Supervisor escalation on turn failure", () => {
  it("escalates to WAITING_HUMAN when agent halts on PREMATURE_QUIESCENCE", async () => {
    const mockState: LoadedStateSnapshot = {
      fingerprint: "fp_test_123",
      state: {
        bubble_id: "b_test_01",
        state: "RUNNING",
        round: 1,
        active_role: "implementer",
        active_agent: "dsh",
        execution_context: {
          active_role: "implementer",
          awaited_output_type: "pass_result",
          handoff_id: "implementer:b_test_01:round:1:attempt:1",
          execution_id: "exec_123",
          round: 1,
          started_at: "2026-10-28T10:00:00Z",
          deadline_at: "2026-10-28T18:00:00Z",
          attempt: 1
        }
      } as unknown as LoadedStateSnapshot["state"]
    };

    const quiescenceOutcome: TurnOutcome = {
      kind: "PREMATURE_QUIESCENCE",
      expectedRole: "implementer",
      expectedRound: 1,
      handoffId: "implementer:b_test_01:round:1:attempt:1",
      executionId: "exec_123"
    };

    const escalateSpy = vi.fn().mockResolvedValue(undefined);

    const stepResult = await executeSupervisorLoopStep(
      {
        bubbleId: "b_test_01",
        repoPath: "/tmp/repo",
        worktreePath: "/tmp/worktree",
        statePath: "/tmp/repo/.pairflow/bubbles/b_test_01/state.json",
        transcriptPath: "/tmp/repo/.pairflow/bubbles/b_test_01/transcript.ndjson",
        currentRole: "implementer",
        currentRound: 1,
        readStateSnapshot: () => Promise.resolve(mockState),
        readTranscriptEnvelopes: () => Promise.resolve([]),
        logPipeline: {
          append: vi.fn().mockResolvedValue(undefined),
          readEntries: vi.fn().mockResolvedValue([]),
          close: vi.fn().mockResolvedValue(undefined)
        },
        runTurnWithRetries: () => Promise.resolve(quiescenceOutcome),
        onContextSwitched: vi.fn().mockResolvedValue(undefined),
        escalateToWaitingHuman: escalateSpy
      },
      undefined
    );

    expect(escalateSpy).toHaveBeenCalledTimes(1);
    expect(escalateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "implementer",
        round: 1,
        outcome: quiescenceOutcome
      })
    );

    expect(stepResult.action).toBe("terminal");
    if (stepResult.action !== "terminal") {
      throw new Error("Expected terminal stepResult");
    }
    expect(stepResult.outcome?.kind).toBe("PREMATURE_QUIESCENCE");
  });

  it("BubbleSupervisor.escalateToWaitingHuman writes HUMAN_QUESTION and updates state to WAITING_HUMAN", async () => {
    const mockState: LoadedStateSnapshot = {
      fingerprint: "fp_test_456",
      state: {
        bubble_id: "b_test_02",
        state: "RUNNING",
        round: 1,
        active_role: "implementer",
        active_agent: "dsh",
        active_since: "2026-10-28T10:00:00.000Z",
        round_role_history: [],
        execution_context: {
          active_role: "implementer",
          awaited_output_type: "pass_result",
          handoff_id: "implementer:b_test_02:round:1:attempt:1",
          execution_id: "exec_456",
          round: 1,
          started_at: "2026-10-28T10:00:00.000Z",
          deadline_at: "2026-10-28T18:00:00.000Z",
          attempt: 1
        }
      } as unknown as LoadedStateSnapshot["state"]
    };

    let capturedEnvelope: ProtocolEnvelopeDraft | undefined;
    const appendEnvelopeSpy = vi.fn(
      async <TType extends ProtocolMessageType>(
        input: AppendProtocolEnvelopeInput<TType>
      ): Promise<AppendProtocolEnvelopeResult<TType>> => {
        capturedEnvelope = input.envelope;
        return {
          envelope: { id: "msg_hq_01" } as unknown as ProtocolEnvelope<TType>,
          sequence: 1,
          mirrorWriteFailures: []
        };
      }
    );
    let capturedWrittenState: BubbleStateSnapshot | undefined;
    const writeStateSpy = vi.fn(
      async (_statePath: string, state: BubbleStateSnapshot) => {
        capturedWrittenState = state;
        return mockState;
      }
    );
    const emitNotificationSpy = vi.fn().mockResolvedValue(undefined);

    const supervisor = new BubbleSupervisor("b_test_02", {
      channel: {
        initialize: vi.fn().mockResolvedValue(undefined),
        prompt: vi.fn().mockResolvedValue({ messageId: "m1" }),
        wait: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
        onEvent: vi.fn().mockReturnValue(() => {}),
        onStatus: vi.fn().mockReturnValue(() => {}),
        getStatus: vi.fn().mockReturnValue("idle"),
        isAlive: vi.fn().mockReturnValue(true)
      },
      logPipeline: {
        append: vi.fn().mockResolvedValue(undefined),
        readEntries: vi.fn().mockResolvedValue([]),
        close: vi.fn().mockResolvedValue(undefined)
      },
      worktreePath: "/tmp/worktree",
      repoPath: "/tmp/repo",
      readStateSnapshot: () => Promise.resolve(mockState),
      writeStateSnapshot: writeStateSpy,
      appendProtocolEnvelope: appendEnvelopeSpy as unknown as AppendProtocolEnvelopePort,
      emitNotification: emitNotificationSpy,
      bubbleConfig: {
        id: "b_test_02",
        repo_path: "/tmp/repo",
        base_branch: "main",
        bubble_branch: "bubble/b_test_02"
      } as unknown as BubbleSupervisor["bubbleConfig"]
    });

    await supervisor.escalateToWaitingHuman({
      reason: "Agent became quiescent without emitting.",
      role: "implementer",
      round: 1
    });

    expect(appendEnvelopeSpy).toHaveBeenCalledTimes(1);
    expect(capturedEnvelope?.type).toBe("HUMAN_QUESTION");
    if (capturedEnvelope?.type !== "HUMAN_QUESTION") {
      throw new Error("Expected HUMAN_QUESTION envelope");
    }
    expect(capturedEnvelope.recipient).toBe("human");
    expect(capturedEnvelope.sender).toBe("orchestrator");
    expect(capturedEnvelope.payload.question).toContain("Supervisor turn halted for implementer in round 1");

    expect(writeStateSpy).toHaveBeenCalledTimes(1);
    expect(capturedWrittenState?.state).toBe("WAITING_HUMAN");
    expect(capturedWrittenState?.execution_context).toBeNull();

    expect(emitNotificationSpy).toHaveBeenCalledTimes(1);
    expect(emitNotificationSpy).toHaveBeenCalledWith(expect.anything(), "waiting-human");
  });
});
