import { describe, expect, it } from "vitest";

import {
  getAgentRuntimeProfile,
  isAgentNameRegistered,
  isPaneBusyOutput,
  resolvePaneBusyPatterns,
  resolveTmuxPasteOptions
} from "../../../../src/v11/shared/agent/agentRuntimeProfiles.js";

describe("agentRuntimeProfiles", () => {
  it("declares the dsh profile for concurrent tmux pane operation with cli_arg startup prompt delivery", () => {
    const profile = getAgentRuntimeProfile("dsh");
    expect(profile.startupPromptDelivery).toBe("cli_arg");
    expect(profile.minimalPastedGuidance).toBe(true);
    expect(profile.postEmitInterruption).toBe("dsh_double_escape");
    expect(profile.trustPromptHandling).toBe("dsh");
    expect(profile.readiness).toBe("dsh");
    expect(profile.planWatchBackend).toBe("dsh");
    expect(profile.supportsConcurrentPanes).toBe(true);
  });

  it("throws a stable-code error for unknown agents", () => {
    expect(() => getAgentRuntimeProfile("codex" as never)).toThrow(
      "AGENT_RUNTIME_PROFILE_UNKNOWN"
    );
  });

  it("registers only supported agent names", () => {
    expect(isAgentNameRegistered("dsh")).toBe(true);
    expect(isAgentNameRegistered("opencode")).toBe(false);
    expect(isAgentNameRegistered("reasonix")).toBe(false);
    expect(isAgentNameRegistered("codex")).toBe(false);
    expect(isAgentNameRegistered("claude")).toBe(false);
  });

  it("uses default tmux paste options for dsh", () => {
    expect(resolveTmuxPasteOptions("dsh")).toEqual({});
    expect(resolveTmuxPasteOptions(undefined)).toEqual({});
  });

  it("detects dsh pane as busy during working, tool execution, and interrupt prompts", () => {
    const samples = [
      "  ⣾ working · dsh (deepseek-official/deepseek-flash) · esc interrupt",
      "  ⣾ working (step 2) · dsh (lmstudio/pairflow-implementer) · esc interrupt",
      "  ⣾ working · dsh (deepseek-official/deepseek-flash) · esc again to interrupt",
      "esc interrupt",
      "dsh: reasoning:\nChecking bubble status...",
      "dsh: thinking:\nAnalyzing changes..."
    ];

    for (const sample of samples) {
      expect(
        isPaneBusyOutput({ agentName: "dsh", paneOutput: sample }),
        `expected sample to be busy: ${sample}`
      ).toBe(true);
    }
  });

  it("distinguishes idle dsh pane screen from busy states", () => {
    const patterns = resolvePaneBusyPatterns("dsh");
    expect(patterns.length).toBeGreaterThan(0);

    const idleScreen = [
      "● User: Run tests",
      "  💭 Checking test files",
      "  🔧 bash({\"command\":\"pnpm test\"})",
      "  ✓ success: All tests passed",
      "",
      "┃ dsh (implementer · deepseek-official/deepseek-flash) · ask anything",
      "▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀",
      "┃ > "
    ].join("\n");

    expect(isPaneBusyOutput({ agentName: "dsh", paneOutput: idleScreen })).toBe(false);
  });

  it("falls back to all known busy patterns when agentName is undefined or unregistered", () => {
    expect(
      isPaneBusyOutput({
        agentName: undefined,
        paneOutput: "  ⣾ working · dsh (deepseek-official/deepseek-flash) · esc interrupt"
      })
    ).toBe(true);
    expect(
      isPaneBusyOutput({
        agentName: undefined,
        paneOutput: "esc interrupt"
      })
    ).toBe(true);
    expect(
      isPaneBusyOutput({
        agentName: undefined,
        paneOutput: "┃ > \nidle prompt"
      })
    ).toBe(false);
  });
});
