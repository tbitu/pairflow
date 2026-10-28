import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AgentChannelEventEnvelope,
  AgentChannelPort,
  AgentChannelPromptInput,
  AgentChannelStatusEnvelope
} from "../../../../src/v11/ports/agentChannel.js";
import type {
  BubbleLogEntry,
  BubbleLogPipelinePort
} from "../../../../src/v11/ports/bubbleLogging.js";
import type { LoadedStateSnapshot } from "../../../../src/v11/ports/stateSnapshots.js";
import { BubbleSupervisor } from "../../../../src/v11/application/supervisor/bubbleSupervisor.js";
import type { TurnSettlementInspector, TurnOutcome } from "../../../../src/v11/application/supervisor/turnSettlementInspector.js";

const TEST_WORKTREE = join(process.cwd(), ".pairflow", "test-supervisor-worktree");

describe("BubbleSupervisor", () => {
  beforeEach(async () => {
    await rm(TEST_WORKTREE, { recursive: true, force: true });
  });

  afterEach(async () => {
    await rm(TEST_WORKTREE, { recursive: true, force: true });
  });

  it("orchestrates channel turns and pipes events to the logging sink", async () => {
    let eventCallback: ((envelope: AgentChannelEventEnvelope) => void) | null = null;
    let statusCallback: ((envelope: AgentChannelStatusEnvelope) => void) | null = null;

    const loggedEntries: BubbleLogEntry[] = [];
    const appendSpy = vi.fn(async (entry: BubbleLogEntry) => {
      loggedEntries.push(entry);
    });
    const readEntriesSpy = vi.fn().mockResolvedValue([]);
    const closeSpy = vi.fn(async () => {});

    const mockLogPipeline: BubbleLogPipelinePort = {
      append: appendSpy,
      readEntries: readEntriesSpy,
      close: closeSpy
    };

    const initializeSpy = vi.fn().mockResolvedValue({
      serverInfo: { name: "dsh-mock", version: "1.0" }
    });

    const promptSpy = vi.fn().mockImplementation(async (input: AgentChannelPromptInput) => {
      statusCallback?.({ sessionId: input.sessionId, status: "running" });
      eventCallback?.({
        sessionId: input.sessionId,
        event: { type: "thought", content: "Working on task" }
      });
      return { messageId: "msg-1" };
    });

    const waitSpy = vi.fn().mockImplementation(async (sessionId: string) => {
      statusCallback?.({ sessionId, status: "idle" });
    });

    const shutdownSpy = vi.fn().mockResolvedValue(undefined);

    const onEventSpy = vi.fn().mockImplementation((listener: (e: AgentChannelEventEnvelope) => void) => {
      eventCallback = listener;
      return () => {
        eventCallback = null;
      };
    });

    const onStatusSpy = vi.fn().mockImplementation((listener: (s: AgentChannelStatusEnvelope) => void) => {
      statusCallback = listener;
      return () => {
        statusCallback = null;
      };
    });

    const mockChannel: AgentChannelPort = {
      initialize: initializeSpy,
      prompt: promptSpy,
      wait: waitSpy,
      shutdown: shutdownSpy,
      onEvent: onEventSpy,
      onStatus: onStatusSpy,
      getStatus: vi.fn().mockReturnValue("idle"),
      isAlive: vi.fn().mockReturnValue(true)
    };

    const supervisor = new BubbleSupervisor("test-bubble-sup", {
      worktreePath: TEST_WORKTREE,
      channel: mockChannel,
      logPipeline: mockLogPipeline
    });

    await supervisor.start();
    expect(initializeSpy).toHaveBeenCalledWith({
      cwd: TEST_WORKTREE,
      provider: "deepseek-official",
      model: "deepseek-flash"
    });

    // Run Implementer Turn (Round 1)
    await supervisor.runTurn({
      role: "implementer",
      round: 1,
      promptText: "Implement the feature"
    });

    expect(promptSpy).toHaveBeenCalledWith({
      sessionId: "pairflow-implementer-r1",
      text: "Implement the feature"
    });
    expect(waitSpy).toHaveBeenCalledWith("pairflow-implementer-r1");
    expect(supervisor.state.role).toBe("implementer");
    expect(supervisor.state.round).toBe(1);
    expect(supervisor.state.step).toBe(1);

    // Run Reviewer Turn (Round 1)
    await supervisor.runTurn({
      role: "reviewer",
      round: 1,
      promptText: "Review the code"
    });

    expect(promptSpy).toHaveBeenCalledWith({
      sessionId: "pairflow-reviewer-r1",
      text: "Review the code"
    });
    expect(waitSpy).toHaveBeenCalledWith("pairflow-reviewer-r1");
    expect(supervisor.state.role).toBe("reviewer");

    await supervisor.stop();
    expect(shutdownSpy).toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalled();

    // Verify events were piped
    const thoughtEntries = loggedEntries.filter((e) => e.kind === "thought");
    expect(thoughtEntries.length).toBeGreaterThan(0);
  });

  it("drives runLoop through role handoffs until convergence", async () => {
    const states: LoadedStateSnapshot[] = [
      // Turn 1: Implementer active in round 1
      {
        fingerprint: "fp1",
        state: {
          bubble_id: "b_loop",
          state: "RUNNING",
          round: 1,
          active_role: "implementer",
          active_agent: "dsh",
          execution_context: {
            active_role: "implementer",
            round: 1,
            handoff_id: "implementer:b_loop:round:1:attempt:1",
            execution_id: "exec_imp_1"
          }
        } as unknown as LoadedStateSnapshot["state"]
      },
      // Turn 2: Reviewer active in round 1
      {
        fingerprint: "fp2",
        state: {
          bubble_id: "b_loop",
          state: "RUNNING",
          round: 1,
          active_role: "reviewer",
          active_agent: "dsh",
          execution_context: {
            active_role: "reviewer",
            round: 1,
            handoff_id: "reviewer:b_loop:round:1:attempt:1",
            execution_id: "exec_rev_1"
          }
        } as unknown as LoadedStateSnapshot["state"]
      },
      // Final: Converged
      {
        fingerprint: "fp3",
        state: {
          bubble_id: "b_loop",
          state: "READY_FOR_HUMAN_APPROVAL",
          round: 1,
          active_role: "reviewer",
          active_agent: "dsh",
          execution_context: null
        } as unknown as LoadedStateSnapshot["state"]
      }
    ];

    let stateIndex = 0;
    const readStateSnapshot = vi.fn().mockImplementation(() => {
      const snap = states[stateIndex];
      return Promise.resolve(snap);
    });

    const outcomes: TurnOutcome[] = [
      {
        kind: "EMIT_SUCCESS",
        status: "RUNNING",
        nextRole: "reviewer",
        nextRound: 1,
        isConverged: false,
        isWaitingHuman: false
      },
      {
        kind: "EMIT_SUCCESS",
        status: "READY_FOR_HUMAN_APPROVAL",
        nextRole: null,
        nextRound: 1,
        isConverged: true,
        isWaitingHuman: false
      }
    ];

    let outcomeIndex = 0;
    const inspectTurnOutcomeSpy = vi.fn().mockImplementation(() => {
      const outcome = outcomes[outcomeIndex++];
      stateIndex++;
      return Promise.resolve(outcome);
    });

    const mockInspector = {
      inspectTurnOutcome: inspectTurnOutcomeSpy
    } as unknown as TurnSettlementInspector;

    const promptSpy = vi.fn().mockResolvedValue({ messageId: "msg-1" });
    const waitSpy = vi.fn().mockResolvedValue(undefined);

    const mockChannel: AgentChannelPort = {
      initialize: vi.fn().mockResolvedValue({}),
      prompt: promptSpy,
      wait: waitSpy,
      shutdown: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn().mockReturnValue(() => {}),
      onStatus: vi.fn().mockReturnValue(() => {}),
      getStatus: vi.fn().mockReturnValue("idle"),
      isAlive: vi.fn().mockReturnValue(true)
    };

    const mockLogPipeline: BubbleLogPipelinePort = {
      append: vi.fn().mockResolvedValue(undefined),
      readEntries: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(undefined)
    };

    const supervisor = new BubbleSupervisor("b_loop", {
      worktreePath: TEST_WORKTREE,
      channel: mockChannel,
      logPipeline: mockLogPipeline,
      settlementInspector: mockInspector,
      readStateSnapshot
    });

    await supervisor.start();
    const finalOutcome = await supervisor.runLoop();

    expect(finalOutcome?.kind).toBe("EMIT_SUCCESS");
    if (finalOutcome?.kind === "EMIT_SUCCESS") {
      expect(finalOutcome.isConverged).toBe(true);
    }
    expect(promptSpy).toHaveBeenCalledTimes(2);
    expect(waitSpy).toHaveBeenCalledTimes(2);
    await supervisor.stop();
  });

  it("handles premature quiescence by sending protocol nudge", async () => {
    const states: LoadedStateSnapshot[] = [
      {
        fingerprint: "fp1",
        state: {
          bubble_id: "b_nudge",
          state: "RUNNING",
          round: 1,
          active_role: "implementer",
          active_agent: "dsh",
          execution_context: {
            active_role: "implementer",
            round: 1,
            handoff_id: "implementer:b_nudge:round:1:attempt:1",
            execution_id: "exec_1"
          }
        } as unknown as LoadedStateSnapshot["state"]
      },
      {
        fingerprint: "fp2",
        state: {
          bubble_id: "b_nudge",
          state: "READY_FOR_HUMAN_APPROVAL",
          round: 1,
          active_role: "implementer",
          active_agent: "dsh",
          execution_context: null
        } as unknown as LoadedStateSnapshot["state"]
      }
    ];

    let stateIndex = 0;
    const readStateSnapshot = vi.fn().mockImplementation(() => {
      return Promise.resolve(states[stateIndex]);
    });

    const outcomes: TurnOutcome[] = [
      // First turn ended with premature quiescence
      {
        kind: "PREMATURE_QUIESCENCE",
        expectedRole: "implementer",
        expectedRound: 1,
        handoffId: "implementer:b_nudge:round:1:attempt:1",
        executionId: "exec_1"
      },
      // After nudge, emit succeeded and converged
      {
        kind: "EMIT_SUCCESS",
        status: "READY_FOR_HUMAN_APPROVAL",
        nextRole: null,
        nextRound: 1,
        isConverged: true,
        isWaitingHuman: false
      }
    ];

    let outcomeIndex = 0;
    const inspectTurnOutcomeSpy = vi.fn().mockImplementation(() => {
      const outcome = outcomes[outcomeIndex++];
      if (outcome?.kind === "EMIT_SUCCESS") {
        stateIndex++;
      }
      return Promise.resolve(outcome);
    });

    const mockInspector = {
      inspectTurnOutcome: inspectTurnOutcomeSpy
    } as unknown as TurnSettlementInspector;

    const prompts: string[] = [];
    const promptSpy = vi.fn().mockImplementation((input: AgentChannelPromptInput) => {
      prompts.push(input.text ?? "");
      return Promise.resolve({ messageId: "msg-1" });
    });

    const mockChannel: AgentChannelPort = {
      initialize: vi.fn().mockResolvedValue({}),
      prompt: promptSpy,
      wait: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn().mockReturnValue(() => {}),
      onStatus: vi.fn().mockReturnValue(() => {}),
      getStatus: vi.fn().mockReturnValue("idle"),
      isAlive: vi.fn().mockReturnValue(true)
    };

    const mockLogPipeline: BubbleLogPipelinePort = {
      append: vi.fn().mockResolvedValue(undefined),
      readEntries: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(undefined)
    };

    const supervisor = new BubbleSupervisor("b_nudge", {
      worktreePath: TEST_WORKTREE,
      channel: mockChannel,
      logPipeline: mockLogPipeline,
      settlementInspector: mockInspector,
      readStateSnapshot
    });

    await supervisor.start();
    const finalOutcome = await supervisor.runLoop();

    expect(finalOutcome?.kind).toBe("EMIT_SUCCESS");
    expect(prompts.length).toBe(2);
    expect(prompts[1] ?? "").toContain("PAIRFLOW PROTOCOL DIRECTIVE");
    expect(prompts[1] ?? "").toContain("execute 'pairflow agent emit'");
    await supervisor.stop();
  });

  it("dynamically resolves role models from agentsConfig when dispatching turns", async () => {
    const initializeSpy = vi.fn().mockResolvedValue({
      serverInfo: { name: "dsh-mock", version: "1.0" }
    });

    const mockChannel: AgentChannelPort = {
      initialize: initializeSpy,
      prompt: vi.fn().mockResolvedValue({ messageId: "msg-1" }),
      wait: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn().mockReturnValue(() => {}),
      onStatus: vi.fn().mockReturnValue(() => {}),
      getStatus: vi.fn().mockReturnValue("idle"),
      isAlive: vi.fn().mockReturnValue(true)
    };

    const mockLogPipeline: BubbleLogPipelinePort = {
      append: vi.fn().mockResolvedValue(undefined),
      readEntries: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(undefined)
    };

    const supervisor = new BubbleSupervisor("b_models", {
      worktreePath: TEST_WORKTREE,
      channel: mockChannel,
      logPipeline: mockLogPipeline,
      agentsConfig: {
        implementer: "dsh",
        implementer_model: "lmstudio/pairflow-implementer",
        reviewer: "dsh",
        reviewer_model: "deepseek-flash",
        meta_reviewer: "dsh",
        meta_reviewer_model: "lmstudio/pairflow-meta-reviewer"
      }
    });

    await supervisor.start();
    // On start (default role: implementer)
    expect(initializeSpy).toHaveBeenCalledWith({
      cwd: TEST_WORKTREE,
      provider: "lmstudio",
      model: "pairflow-implementer"
    });

    // Run reviewer turn
    await supervisor.runTurn({
      role: "reviewer",
      round: 1,
      promptText: "Review changes"
    });

    expect(initializeSpy).toHaveBeenCalledWith({
      cwd: TEST_WORKTREE,
      provider: "deepseek-official",
      model: "deepseek-flash"
    });

    // Run meta_reviewer turn
    await supervisor.runTurn({
      role: "meta_reviewer",
      round: 1,
      promptText: "Meta review"
    });

    expect(initializeSpy).toHaveBeenCalledWith({
      cwd: TEST_WORKTREE,
      provider: "lmstudio",
      model: "pairflow-meta-reviewer"
    });

    await supervisor.stop();
  });

  it("retries turn when channel throws and succeeds on retry", async () => {
    let waitCalls = 0;
    const waitSpy = vi.fn().mockImplementation(async () => {
      waitCalls++;
      if (waitCalls === 1) {
        throw new Error("dsh process exited unexpectedly with code 1");
      }
    });

    const mockChannel: AgentChannelPort = {
      initialize: vi.fn().mockResolvedValue({ serverInfo: { name: "dsh-mock", version: "1.0" } }),
      prompt: vi.fn().mockResolvedValue({ messageId: "msg-1" }),
      wait: waitSpy,
      shutdown: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn().mockReturnValue(() => {}),
      onStatus: vi.fn().mockReturnValue(() => {}),
      getStatus: vi.fn().mockReturnValue("idle"),
      isAlive: vi.fn().mockReturnValue(true)
    };

    const loggedEntries: BubbleLogEntry[] = [];
    const mockLogPipeline: BubbleLogPipelinePort = {
      append: vi.fn(async (entry: BubbleLogEntry) => {
        loggedEntries.push(entry);
      }),
      readEntries: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(undefined)
    };

    const inspectSpy = vi.fn().mockResolvedValue({
      kind: "EMIT_SUCCESS",
      status: "READY_FOR_HUMAN_APPROVAL",
      nextRole: null,
      nextRound: 1,
      isConverged: true,
      isWaitingHuman: false
    });

    const mockInspector = {
      inspectTurnOutcome: inspectSpy
    } as unknown as TurnSettlementInspector;

    const stateSnapshot: LoadedStateSnapshot = {
      fingerprint: "fp1",
      state: {
        bubble_id: "b_retry",
        state: "RUNNING",
        round: 1,
        active_role: "implementer",
        active_agent: "dsh",
        execution_context: {
          active_role: "implementer",
          round: 1,
          handoffId: "implementer:b_retry:round:1:attempt:1",
          handoff_id: "implementer:b_retry:round:1:attempt:1",
          execution_id: "exec_retry_1"
        }
      } as unknown as LoadedStateSnapshot["state"]
    };

    const supervisor = new BubbleSupervisor("b_retry", {
      worktreePath: TEST_WORKTREE,
      channel: mockChannel,
      logPipeline: mockLogPipeline,
      settlementInspector: mockInspector,
      readStateSnapshot: vi.fn().mockResolvedValue(stateSnapshot)
    });

    await supervisor.start();
    const outcome = await supervisor.runLoop();
    await supervisor.stop();

    expect(outcome?.kind).toBe("EMIT_SUCCESS");
    expect(waitCalls).toBe(2);
    const errorLogs = loggedEntries.filter((e) => e.kind === "error");
    expect(errorLogs.length).toBe(1);
    expect(errorLogs[0]?.message).toContain("Supervisor turn attempt 1/2");
  });

  it("halts gracefully with TURN_ERROR when channel retries are exhausted without crashing", async () => {
    const waitSpy = vi.fn().mockRejectedValue(new Error("dsh process exited unexpectedly with code 137"));

    const mockChannel: AgentChannelPort = {
      initialize: vi.fn().mockResolvedValue({ serverInfo: { name: "dsh-mock", version: "1.0" } }),
      prompt: vi.fn().mockResolvedValue({ messageId: "msg-1" }),
      wait: waitSpy,
      shutdown: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn().mockReturnValue(() => {}),
      onStatus: vi.fn().mockReturnValue(() => {}),
      getStatus: vi.fn().mockReturnValue("idle"),
      isAlive: vi.fn().mockReturnValue(false)
    };

    const loggedEntries: BubbleLogEntry[] = [];
    const mockLogPipeline: BubbleLogPipelinePort = {
      append: vi.fn(async (entry: BubbleLogEntry) => {
        loggedEntries.push(entry);
      }),
      readEntries: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(undefined)
    };

    const stateSnapshot: LoadedStateSnapshot = {
      fingerprint: "fp1",
      state: {
        bubble_id: "b_fatal",
        state: "RUNNING",
        round: 1,
        active_role: "implementer",
        active_agent: "dsh",
        execution_context: {
          active_role: "implementer",
          round: 1,
          handoffId: "implementer:b_fatal:round:1:attempt:1",
          handoff_id: "implementer:b_fatal:round:1:attempt:1",
          execution_id: "exec_fatal_1"
        }
      } as unknown as LoadedStateSnapshot["state"]
    };

    const supervisor = new BubbleSupervisor("b_fatal", {
      worktreePath: TEST_WORKTREE,
      channel: mockChannel,
      logPipeline: mockLogPipeline,
      readStateSnapshot: vi.fn().mockResolvedValue(stateSnapshot)
    });

    await supervisor.start();
    const outcome = await supervisor.runLoop();
    await supervisor.stop();

    expect(outcome?.kind).toBe("TURN_ERROR");
    if (outcome && outcome.kind === "TURN_ERROR") {
      expect(outcome.errorReason).toContain("137");
    }
  });
});
