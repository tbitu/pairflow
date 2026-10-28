import { describe, expect, it } from "vitest";

import { composeTurnPrompt } from "../../../../src/v11/application/supervisor/turnPromptComposer.js";
import type { ProtocolEnvelope } from "../../../../src/v11/shared/protocol/protocolEnvelopeContract.js";

describe("turnPromptComposer", () => {
  const baseInput = {
    bubbleId: "b_test_01",
    worktreePath: "/tmp/worktree",
    handoffId: "hand_123",
    executionId: "exec_456"
  };

  it("composes round 1 kickoff prompt for implementer", () => {
    const prompt = composeTurnPrompt({
      ...baseInput,
      activeRole: "implementer",
      round: 1
    });

    expect(prompt).toContain("[pairflow] bubble=b_test_01 kickoff.");
    expect(prompt).toContain(".pairflow/bubbles/b_test_01/artifacts/task.md");
    expect(prompt).toContain("--handoff-id hand_123");
    expect(prompt).toContain("--execution-id exec_456");
    expect(prompt).toContain("pairflow agent emit --kind pass");
  });

  it("composes resume prompt for implementer with reviewer findings", () => {
    const mockEnvelope: ProtocolEnvelope<"PASS"> = {
      id: "env_01",
      bubble_id: "b_test_01",
      sender: "dsh",
      recipient: "dsh",
      type: "PASS",
      round: 1,
      refs: [],
      ts: "2026-10-28T10:00:00Z",
      payload: {
        summary: "Fixes required",
        findings: [
          {
            severity: "P1",
            title: "Missing input validation",
            refs: ["src/input.ts:42"]
          }
        ]
      }
    };

    const prompt = composeTurnPrompt({
      ...baseInput,
      activeRole: "implementer",
      round: 2,
      lastEnvelope: mockEnvelope
    });

    expect(prompt).toContain("resume kickoff (implementer)");
    expect(prompt).toContain("State is RUNNING at round 2.");
    expect(prompt).toContain("Reviewer verdict: Fixes required");
    expect(prompt).toContain("- [P1] Missing input validation");
    expect(prompt).toContain("Implement the requested fixes");
  });

  it("composes round 1 review prompt for reviewer", () => {
    const mockEnvelope: ProtocolEnvelope<"PASS"> = {
      id: "env_02",
      bubble_id: "b_test_01",
      sender: "dsh",
      recipient: "dsh",
      type: "PASS",
      round: 1,
      refs: [],
      ts: "2026-10-28T10:00:00Z",
      payload: {
        summary: "Implemented auth middleware"
      }
    };

    const prompt = composeTurnPrompt({
      ...baseInput,
      activeRole: "reviewer",
      round: 1,
      lastEnvelope: mockEnvelope
    });

    expect(prompt).toContain("review kickoff (reviewer)");
    expect(prompt).toContain("Implementer pass summary: Implemented auth middleware");
    expect(prompt).toContain("In round 1, declare findings explicitly: use --finding");
  });

  it("composes round > 1 review prompt with convergence options for reviewer", () => {
    const prompt = composeTurnPrompt({
      ...baseInput,
      activeRole: "reviewer",
      round: 2
    });

    expect(prompt).toContain("Outcome options:");
    expect(prompt).toContain("Clean post-gate -> pairflow agent emit --kind convergence");
  });

  it("composes prompt for meta-reviewer", () => {
    const prompt = composeTurnPrompt({
      ...baseInput,
      activeRole: "meta_reviewer",
      round: 2
    });

    expect(prompt).toContain("meta-review kickoff");
    expect(prompt).toContain("pairflow agent emit --kind meta_review_result");
  });

  it("composes resume prompt incorporating human reply message", () => {
    const mockEnvelope: ProtocolEnvelope<"HUMAN_REPLY"> = {
      id: "env_03",
      bubble_id: "b_test_01",
      sender: "human",
      recipient: "dsh",
      type: "HUMAN_REPLY",
      round: 1,
      refs: [],
      ts: "2026-10-28T10:05:00Z",
      payload: {
        message: "Please proceed with SQLite for tests."
      }
    };

    const prompt = composeTurnPrompt({
      ...baseInput,
      activeRole: "implementer",
      round: 1,
      lastEnvelope: mockEnvelope
    });

    expect(prompt).toContain("Human reply to your question:");
    expect(prompt).toContain("Please proceed with SQLite for tests.");
    expect(prompt).toContain("Resume implementing the task with this guidance.");
  });

  it("composes rework prompt when approval decision is rework", () => {
    const mockEnvelope: ProtocolEnvelope<"APPROVAL_DECISION"> = {
      id: "env_04",
      bubble_id: "b_test_01",
      sender: "human",
      recipient: "dsh",
      type: "APPROVAL_DECISION",
      round: 2,
      refs: [],
      ts: "2026-10-28T10:10:00Z",
      payload: {
        decision: "rework",
        message: "Need unit tests for auth error cases",
        findings: [
          {
            severity: "P1",
            title: "Missing auth error test cases"
          }
        ]
      }
    };

    const prompt = composeTurnPrompt({
      ...baseInput,
      activeRole: "implementer",
      round: 2,
      lastEnvelope: mockEnvelope
    });

    expect(prompt).toContain("rework kickoff (implementer)");
    expect(prompt).toContain("Rework decision: Need unit tests for auth error cases");
    expect(prompt).toContain("- [P1] Missing auth error test cases");
  });
});
