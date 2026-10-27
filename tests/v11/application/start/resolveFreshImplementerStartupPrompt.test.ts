import { describe, expect, it } from "vitest";

import { resolveFreshImplementerStartupPrompt } from "../../../../src/v11/application/start/internal/runtime/resumeStartupPrompts.js";
import { shouldSubmitStartupPrompt } from "../../../../src/v11/shared/command/startupPromptGate.js";

function makeContext(agent: "dsh") {
  return {
    context: {
      resolved: {
        bubbleId: "b_fresh_start_01",
        repoPath: "/tmp/repo",
        bubblePaths: {
          taskArtifactPath: "/tmp/worktree/.pairflow/task.md"
        },
        bubbleConfig: {
          review_artifact_type: "code",
          pairflow_command_profile: "external",
          commands: {}
        }
      }
    },
    launchWorkspacePath: "/tmp/worktree",
    implementerAgent: agent
  } as never;
}

describe("resolveFreshImplementerStartupPrompt", () => {
  it("returns undefined for dsh so the kickoff is delivered cleanly", () => {
    const prompt = resolveFreshImplementerStartupPrompt(makeContext("dsh"));
    expect(prompt).toBeUndefined();
    expect(
      shouldSubmitStartupPrompt("dsh", prompt)
    ).toBe(false);
  });
});
