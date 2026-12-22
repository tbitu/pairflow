import { describe, expect, it } from "vitest";

import { resolveResumeKickoffMessages } from "../../../../src/v11/application/start/internal/prompts/startCommandResumeKickoffMessages.js";
import type { PersistedBubbleStateSnapshot } from "../../../../src/v11/domain/state/snapshot/persistedBubbleStateSnapshot.js";

function createRunningMetaReviewerState(
  activeAgent: "dsh",
  activeRole: "implementer" | "reviewer" | "meta_reviewer" = "meta_reviewer"
): PersistedBubbleStateSnapshot {
  return {
    bubble_id: "b_resume_kickoff_meta_01",
    state: "RUNNING",
    round: 4,
    active_agent: activeAgent,
    active_since: "2026-04-26T12:00:00.000Z",
    active_role: activeRole,
    execution_context: null,
    round_role_history: [],
    last_command_at: "2026-04-26T12:00:00.000Z"
  };
}

function createBaseInput(state: PersistedBubbleStateSnapshot) {
  return {
    bubbleId: "b_resume_kickoff_meta_01",
    repoPath: "/tmp/repo",
    workspacePath: "/tmp/worktree",
    taskArtifactPath: "/tmp/worktree/.pairflow/task.md",
    reviewArtifactType: "code" as const,
    pairflowCommandProfile: "external" as const,
    state,
    transcriptSummary: "resume-summary: meta-review active",
    implementerAgent: "dsh" as const,
    reviewerAgent: "dsh" as const,
    metaReviewerAgent: "dsh" as const
  };
}

describe("startCommandResumeKickoffMessages", () => {
  it("sends the meta-reviewer kickoff only when RUNNING meta-review authority matches the configured agent", () => {
    const resolved = resolveResumeKickoffMessages(
      createBaseInput(createRunningMetaReviewerState("dsh"))
    );

    expect(resolved.metaReviewerKickoffMessage).toContain(
      "resume kickoff (meta-reviewer)"
    );
    expect(resolved.kickoffDiagnostic).toBeUndefined();
    expect(resolved.implementerKickoffMessage).toBeUndefined();
    expect(resolved.reviewerKickoffMessage).toBeUndefined();
  });

  it("fails closed with a diagnostic when RUNNING meta-review authority does not match the configured agent", () => {
    const resolved = resolveResumeKickoffMessages(
      createBaseInput(createRunningMetaReviewerState("review-gpt" as never))
    );

    expect(resolved.metaReviewerKickoffMessage).toBeUndefined();
    expect(resolved.kickoffDiagnostic).toContain(
      "RUNNING meta-review state active context is inconsistent;"
    );
    expect(resolved.kickoffDiagnostic).toContain("active_role=meta_reviewer,");
    expect(resolved.kickoffDiagnostic).toContain("active_agent=review-gpt.");
    expect(resolved.kickoffDiagnostic).toContain(
      "configured_meta_reviewer=dsh."
    );
  });

  it("routes a dsh meta-reviewer resume through the minimal kickoff (no long guidance)", () => {
    const resolved = resolveResumeKickoffMessages({
      ...createBaseInput(createRunningMetaReviewerState("dsh")),
      metaReviewerAgent: "dsh" as const
    });

    expect(resolved.metaReviewerKickoffMessage).toBeDefined();
    expect(resolved.metaReviewerKickoffMessage).toContain(
      "resume kickoff (meta-reviewer)"
    );
    expect(resolved.kickoffDiagnostic).toBeUndefined();
  });

  it("routes a dsh implementer resume through the minimal kickoff", () => {
    const resolved = resolveResumeKickoffMessages({
      ...createBaseInput(createRunningMetaReviewerState("dsh", "implementer")),
      implementerAgent: "dsh" as const
    });

    expect(resolved.implementerKickoffMessage).toBeDefined();
    expect(resolved.implementerKickoffMessage).toContain(
      "resume kickoff (implementer)"
    );
    expect(resolved.implementerKickoffMessage).toContain(
      "Read task file now:"
    );
    expect(resolved.kickoffDiagnostic).toBeUndefined();
  });

  it("includes role instructions in resume kickoff when role artifact paths are provided", () => {
    const implementerResolved = resolveResumeKickoffMessages({
      ...createBaseInput(createRunningMetaReviewerState("dsh", "implementer")),
      implementerAgent: "dsh" as const,
      roleImplementerArtifactPath: ".pairflow/bubbles/b1/artifacts/role-implementer.md"
    });
    expect(implementerResolved.implementerKickoffMessage).toContain(
      "Read role instructions now: .pairflow/bubbles/b1/artifacts/role-implementer.md."
    );

    const reviewerResolved = resolveResumeKickoffMessages({
      ...createBaseInput(createRunningMetaReviewerState("dsh", "reviewer")),
      reviewerAgent: "dsh" as const,
      roleReviewerArtifactPath: ".pairflow/bubbles/b1/artifacts/role-reviewer.md"
    });
    expect(reviewerResolved.reviewerKickoffMessage).toContain(
      "Read role instructions now: .pairflow/bubbles/b1/artifacts/role-reviewer.md."
    );

    const metaReviewerResolved = resolveResumeKickoffMessages({
      ...createBaseInput(createRunningMetaReviewerState("dsh")),
      metaReviewerAgent: "dsh" as const,
      roleMetaReviewerArtifactPath: ".pairflow/bubbles/b1/artifacts/role-meta-reviewer.md"
    });
    expect(metaReviewerResolved.metaReviewerKickoffMessage).toContain(
      "Read role instructions now: .pairflow/bubbles/b1/artifacts/role-meta-reviewer.md."
    );
  });
});
