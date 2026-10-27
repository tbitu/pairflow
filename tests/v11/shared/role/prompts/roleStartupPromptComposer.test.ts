import { describe, expect, it } from "vitest";

import { composeRolePrompt } from "../../../../../src/v11/shared/role/prompts/roleStartupPromptComposer.js";
import type { PairflowCommandProfile } from "../../../../../src/v11/shared/config/bubbleConfigVocabulary.js";

const profile: PairflowCommandProfile = "external";

const baseContext = {
  bubbleId: "b_role_01",
  repoPath: "/tmp/repo/pairflow",
  workspacePath: "/tmp/worktree/role-test",
  taskArtifactPath: "tasks/test.md",
  pairflowCommandProfile: profile
};

describe("composeRolePrompt (non-tmux_paste agents return undefined)", () => {
  it("returns undefined for dsh on startup (role delivered via role artifact and CLI arg)", () => {
    const prompt = composeRolePrompt({
      agentName: "dsh",
      role: "implementer",
      phase: "startup",
      context: baseContext
    });

    expect(prompt).toBeUndefined();
  });

  it("returns undefined for dsh reviewer on startup", () => {
    const prompt = composeRolePrompt({
      agentName: "dsh",
      role: "reviewer",
      phase: "startup",
      context: {
        ...baseContext,
        policySnapshotPathAbs: "/tmp/bubble/policy.md"
      }
    });

    expect(prompt).toBeUndefined();
  });

  it("returns undefined for dsh meta-reviewer on startup", () => {
    const prompt = composeRolePrompt({
      agentName: "dsh",
      role: "meta_reviewer",
      phase: "startup",
      context: baseContext
    });

    expect(prompt).toBeUndefined();
  });

  it("returns undefined for dsh on resume", () => {
    const prompt = composeRolePrompt({
      agentName: "dsh",
      role: "implementer",
      phase: "resume",
      context: {
        ...baseContext,
        state: { state: "RUNNING", round: 1, active_agent: "dsh", active_role: "implementer", active_since: null },
        transcriptSummary: "implements a test task"
      }
    });

    expect(prompt).toBeUndefined();
  });
});
