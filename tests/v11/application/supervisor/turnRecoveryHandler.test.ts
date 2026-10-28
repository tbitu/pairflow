import { describe, expect, it, vi } from "vitest";

import {
  nudgePrematureQuiescence,
  retryRejectedEmit
} from "../../../../src/v11/application/supervisor/turnRecoveryHandler.js";
import type { AgentChannelPort, AgentChannelPromptInput } from "../../../../src/v11/ports/agentChannel.js";
import type { BubbleLogPipelinePort } from "../../../../src/v11/ports/bubbleLogging.js";
import type {
  TurnOutcome,
  TurnSettlementInspector
} from "../../../../src/v11/application/supervisor/turnSettlementInspector.js";

describe("turnRecoveryHandler", () => {
  it("nudges on premature quiescence up to 2 times until success", async () => {
    const prompts: string[] = [];
    const promptSpy = vi.fn().mockImplementation((input: AgentChannelPromptInput) => {
      prompts.push(input.text ?? "");
      return Promise.resolve({ messageId: "msg-1" });
    });

    const mockChannel: AgentChannelPort = {
      initialize: vi.fn(),
      prompt: promptSpy,
      wait: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn(),
      onEvent: vi.fn(),
      onStatus: vi.fn(),
      getStatus: vi.fn().mockReturnValue("idle"),
      isAlive: vi.fn().mockReturnValue(true)
    };

    const mockLogPipeline: BubbleLogPipelinePort = {
      append: vi.fn().mockResolvedValue(undefined),
      readEntries: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(undefined)
    };

    let inspectionCount = 0;
    const inspectOutcomeSpy = vi.fn().mockImplementation(() => {
      inspectionCount++;
      if (inspectionCount === 1) {
        return Promise.resolve<TurnOutcome>({
          kind: "PREMATURE_QUIESCENCE",
          expectedRole: "implementer",
          expectedRound: 1,
          handoffId: "hand-1",
          executionId: "exec-1"
        });
      }
      return Promise.resolve<TurnOutcome>({
        kind: "EMIT_SUCCESS",
        status: "RUNNING",
        nextRole: "reviewer",
        nextRound: 1,
        isConverged: false,
        isWaitingHuman: false
      });
    });

    const mockInspector = {
      inspectTurnOutcome: inspectOutcomeSpy
    } as unknown as TurnSettlementInspector;

    const outcome = await nudgePrematureQuiescence({
      bubbleId: "b_rec_01",
      worktreePath: "/tmp/wt",
      sessionId: "session-1",
      activeRole: "implementer",
      round: 1,
      handoffId: "hand-1",
      executionId: "exec-1",
      turnStartedAt: "2026-10-28T10:00:00Z",
      channel: mockChannel,
      logPipeline: mockLogPipeline,
      settlementInspector: mockInspector,
      initialOutcome: {
        kind: "PREMATURE_QUIESCENCE",
        expectedRole: "implementer",
        expectedRound: 1,
        handoffId: "hand-1",
        executionId: "exec-1"
      }
    });

    expect(outcome.kind).toBe("EMIT_SUCCESS");
    expect(prompts.length).toBe(2);
    expect(prompts[0]).toContain("PAIRFLOW PROTOCOL DIRECTIVE");
    expect(prompts[0]).toContain("execute 'pairflow agent emit'");
  });

  it("retries rejected emit with error reason and fix hint in prompt", async () => {
    const prompts: string[] = [];
    const promptSpy = vi.fn().mockImplementation((input: AgentChannelPromptInput) => {
      prompts.push(input.text ?? "");
      return Promise.resolve({ messageId: "msg-1" });
    });

    const mockChannel: AgentChannelPort = {
      initialize: vi.fn(),
      prompt: promptSpy,
      wait: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn(),
      onEvent: vi.fn(),
      onStatus: vi.fn(),
      getStatus: vi.fn().mockReturnValue("idle"),
      isAlive: vi.fn().mockReturnValue(true)
    };

    const mockLogPipeline: BubbleLogPipelinePort = {
      append: vi.fn().mockResolvedValue(undefined),
      readEntries: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(undefined)
    };

    const inspectOutcomeSpy = vi.fn().mockResolvedValue({
      kind: "EMIT_SUCCESS",
      status: "RUNNING",
      nextRole: "implementer",
      nextRound: 2,
      isConverged: false,
      isWaitingHuman: false
    } satisfies TurnOutcome);

    const mockInspector = {
      inspectTurnOutcome: inspectOutcomeSpy
    } as unknown as TurnSettlementInspector;

    const outcome = await retryRejectedEmit({
      bubbleId: "b_rec_02",
      worktreePath: "/tmp/wt",
      sessionId: "session-2",
      activeRole: "reviewer",
      round: 1,
      handoffId: "hand-2",
      executionId: "exec-2",
      turnStartedAt: "2026-10-28T10:00:00Z",
      channel: mockChannel,
      logPipeline: mockLogPipeline,
      settlementInspector: mockInspector,
      rejection: {
        kind: "EMIT_REJECTED",
        errorReason: "REVIEWER_ROUND_ONE_FINDINGS_REQUIRED",
        fixHint: "Provide findings explicitly via --finding or pass --no-findings",
        args: ["--kind", "pass"]
      }
    });

    expect(outcome.kind).toBe("EMIT_SUCCESS");
    expect(prompts.length).toBe(1);
    expect(prompts[0]).toContain("PAIRFLOW EMIT REJECTED");
    expect(prompts[0]).toContain("Error: REVIEWER_ROUND_ONE_FINDINGS_REQUIRED");
    expect(prompts[0]).toContain("Fix: Provide findings explicitly via --finding or pass --no-findings");
  });
});
