import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { seedBubbleTmuxPaneMessages, shouldSkipKickoffAfterStartup } from "../../../../../src/v11/infrastructure/channel/tmux/tmuxManagerPaneSeed.js";

describe("shouldSkipKickoffAfterStartup (two-paste model)", () => {
  it("does not skip the per-task kickoff when no startup prompt was submitted", () => {
    expect(shouldSkipKickoffAfterStartup("dsh", false)).toBe(false);
    expect(shouldSkipKickoffAfterStartup(undefined, false)).toBe(false);
  });

  it("skips the kickoff after startup prompt submission for non-tmux_paste agents", () => {
    expect(shouldSkipKickoffAfterStartup("dsh", true)).toBe(true);
  });

  it("keeps the historical skip for unknown/undefined agents", () => {
    expect(shouldSkipKickoffAfterStartup(undefined, true)).toBe(true);
  });
});

describe("seed kickoff paste: settle window, drop recovery, loud failure", () => {
  const KICKOFF_MESSAGE =
    "[pairflow] bubble=b_seed_unit kickoff. Read the task file and implement it in this workspace.";

  type RunnerArgs = string[];

  interface SeedRunnerFixture {
    runner: (args: RunnerArgs) => Promise<{
      stdout: string;
      stderr: string;
      exitCode: number;
    }>;
    calls: RunnerArgs[];
  }

  function createSeedRunner(input: {
    /** Text returned for readiness captures (non -S captures). */
    readyText: string;
    /** Text returned for marker captures (-S -200 captures). */
    markerPaneText: string;
  }): SeedRunnerFixture {
    const calls: RunnerArgs[] = [];
    const runner = async (args: RunnerArgs) => {
      calls.push(args);
      if (args[0] === "capture-pane") {
        const isMarkerCapture = args.includes("-S");
        return {
          stdout: isMarkerCapture ? input.markerPaneText : input.readyText,
          stderr: "",
          exitCode: 0
        };
      }
      // display-message (pane_pid / pane_in_mode preflight): fail so the
      // reasonix readiness process-tree walk is skipped and the preflight
      // short-circuits (both are covered by the screen-text checks).
      if (args[0] === "display-message") {
        return { stdout: "", stderr: "", exitCode: 1 };
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    };
    return { runner, calls };
  }

  function seedInput(
    fixture: SeedRunnerFixture,
    agentName: "dsh"
  ): Parameters<typeof seedBubbleTmuxPaneMessages>[0] {
    return {
      runner: fixture.runner,
      implementerPaneId: "pf-b_seed_unit:0.1",
      reviewerPaneId: "pf-b_seed_unit:0.1",
      metaReviewerPaneId: "pf-b_seed_unit:0.1",
      implementerAgentName: agentName,
      reviewerAgentName: agentName,
      metaReviewerAgentName: agentName,
      launchReviewerAgent: false,
      launchMetaReviewerAgent: false,
      implementerKickoffMessage: KICKOFF_MESSAGE
    };
  }

  function textSendCalls(calls: RunnerArgs[]): RunnerArgs[] {
    return calls.filter(
      (args) => args[0] === "send-keys" && args[3] === "-l"
    );
  }

  function enterCalls(calls: RunnerArgs[]): RunnerArgs[] {
    return calls.filter(
      (args) => args[0] === "send-keys" && args[3] === "Enter"
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function settleUntilResolved(
    promise: Promise<void>,
    budgetMs: number
  ): Promise<void> {
    let done = false;
    void promise.finally(() => {
      done = true;
    });
    for (let step = 0; step < 60 && !done; step += 1) {
      await vi.advanceTimersByTimeAsync(budgetMs);
      await Promise.resolve();
    }
    await promise;
  }

  it("dsh: sends keystrokes once the pane is ready without artificial settle delay or duplicate paste", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fixture = createSeedRunner({
      readyText: "┃ dsh (implementer · deepseek-official/deepseek-flash) · ask anything\n▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\n┃ > ",
      markerPaneText: `${KICKOFF_MESSAGE}\n┃ > `
    });
    const promise = seedBubbleTmuxPaneMessages(seedInput(fixture, "dsh"));

    await vi.advanceTimersByTimeAsync(1_000);
    await Promise.resolve();
    expect(textSendCalls(fixture.calls).length).toBeGreaterThanOrEqual(1);

    await settleUntilResolved(promise, 5_000);
    expect(textSendCalls(fixture.calls)).toHaveLength(1);
    const allErrors = consoleSpy.mock.calls.map((call) => String(call[0])).join("\n");
    expect(allErrors).not.toContain("KICKOFF_DELIVERY_FAILED");
    consoleSpy.mockRestore();
  });

  it("dsh: reports KICKOFF_DELIVERY_FAILED when marker never appears in pane", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fixture = createSeedRunner({
      readyText: "┃ dsh (implementer · deepseek-official/deepseek-flash) · ask anything\n▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\n┃ > ",
      markerPaneText: "┃ > "
    });
    const promise = seedBubbleTmuxPaneMessages(seedInput(fixture, "dsh"));
    await settleUntilResolved(promise, 10_000);

    expect(textSendCalls(fixture.calls)).toHaveLength(1);
    expect(enterCalls(fixture.calls).length).toBeGreaterThanOrEqual(1);

    const allErrors = consoleSpy.mock.calls.map((call) => String(call[0])).join("\n");
    expect(allErrors).toContain("KICKOFF_DELIVERY_FAILED");
    consoleSpy.mockRestore();
  });
});
