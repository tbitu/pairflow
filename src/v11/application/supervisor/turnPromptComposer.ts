import { join } from "node:path";

import type { AgentRole } from "../../../contracts/kernel/agentIdentity.js";
import type { ProtocolEnvelope } from "../../shared/protocol/protocolEnvelopeContract.js";

export interface ComposeTurnPromptInput {
  bubbleId: string;
  worktreePath: string;
  activeRole: AgentRole;
  round: number;
  handoffId: string;
  executionId: string;
  lastEnvelope?: ProtocolEnvelope | undefined;
}

function buildAuthoritySection(input: ComposeTurnPromptInput): string {
  return [
    "Active execution authority for this turn:",
    `  --bubble-id ${input.bubbleId}`,
    `  --repo ${input.worktreePath}`,
    `  --handoff-id ${input.handoffId}`,
    `  --execution-id ${input.executionId}`
  ].join("\n");
}

function composeImplementerTurnPrompt(
  input: ComposeTurnPromptInput,
  authoritySection: string,
  taskArtifactPath: string
): string {
  const lastEnvelope = input.lastEnvelope;
  const payload = lastEnvelope?.payload as Record<string, unknown> | undefined;

  if (lastEnvelope?.type === "HUMAN_REPLY") {
    const replyMessage =
      typeof payload?.message === "string"
        ? payload.message
        : "Human provided reply guidance.";
    return [
      `[pairflow] bubble=${input.bubbleId} resume kickoff (implementer).`,
      `State is RUNNING at round ${input.round}.`,
      `Human reply to your question:`,
      `  "${replyMessage}"`,
      authoritySection,
      "Resume implementing the task with this guidance. When done and all validation checks pass, hand off with:",
      `  pairflow agent emit --kind pass --repo ${input.worktreePath} --bubble-id ${input.bubbleId} --handoff-id ${input.handoffId} --execution-id ${input.executionId} --summary "<what changed + validation>" [--ref .pairflow/evidence/<log>]`
    ].join("\n\n");
  }

  if (lastEnvelope?.type === "APPROVAL_DECISION" && payload?.decision === "rework") {
    const reworkMessage =
      typeof payload?.message === "string" ? payload.message : "Rework requested.";
    const rawFindings = Array.isArray(payload?.findings)
      ? (payload.findings as Array<{ severity?: string; title?: string }>)
      : [];
    const findingsLines = rawFindings.map(
      (f) => `  - [${f.severity ?? "P1"}] ${f.title ?? "Issue"}`
    );
    return [
      `[pairflow] bubble=${input.bubbleId} rework kickoff (implementer).`,
      `State is RUNNING at round ${input.round}.`,
      `Rework decision: ${reworkMessage}`,
      findingsLines.length > 0
        ? `Findings to address:\n${findingsLines.join("\n")}`
        : "Address requested rework items.",
      authoritySection,
      "Implement the requested rework, run validation, and hand off with:",
      `  pairflow agent emit --kind pass --repo ${input.worktreePath} --bubble-id ${input.bubbleId} --handoff-id ${input.handoffId} --execution-id ${input.executionId} --summary "<what changed + validation>" [--ref .pairflow/evidence/<log>]`
    ].join("\n\n");
  }

  if (input.round <= 1 && lastEnvelope?.type !== "PASS") {
    return [
      `[pairflow] bubble=${input.bubbleId} kickoff.`,
      `Read task file now: ${taskArtifactPath}.`,
      authoritySection,
      "Implement the task in this workspace.",
      "When done and all validation checks pass, hand off with:",
      `  pairflow agent emit --kind pass --repo ${input.worktreePath} --bubble-id ${input.bubbleId} --handoff-id ${input.handoffId} --execution-id ${input.executionId} --summary "<what changed + validation>" [--ref .pairflow/evidence/<log>]`
    ].join("\n\n");
  }

  const reviewerSummary =
    typeof payload?.summary === "string"
      ? payload.summary
      : "Reviewer submitted feedback.";
  const rawFindings = Array.isArray(payload?.findings)
    ? (payload.findings as Array<{ severity?: string; title?: string }>)
    : [];
  const findingsLines = rawFindings.map(
    (f) => `  - [${f.severity ?? "P1"}] ${f.title ?? "Issue"}`
  );

  return [
    `[pairflow] bubble=${input.bubbleId} resume kickoff (implementer).`,
    `State is RUNNING at round ${input.round}.`,
    `Reviewer verdict: ${reviewerSummary}`,
    findingsLines.length > 0
      ? `Reviewer findings to address:\n${findingsLines.join("\n")}`
      : "Reviewer requested fixes.",
    authoritySection,
    "Implement the requested fixes, run validation, and hand off with:",
    `  pairflow agent emit --kind pass --repo ${input.worktreePath} --bubble-id ${input.bubbleId} --handoff-id ${input.handoffId} --execution-id ${input.executionId} --summary "<what changed + validation>" [--ref .pairflow/evidence/<log>]`
  ].join("\n\n");
}

function composeReviewerTurnPrompt(
  input: ComposeTurnPromptInput,
  authoritySection: string
): string {
  const lastEnvelope = input.lastEnvelope;
  const payload = lastEnvelope?.payload as Record<string, unknown> | undefined;

  const guidance =
    input.round <= 1
      ? "In round 1, declare findings explicitly: use --finding \"<P0|P1|P2|P3:Title[|ref]>\" or --no-findings with --kind pass."
      : [
          "Outcome options:",
          "  Findings exist -> pairflow agent emit --kind pass --intent fix_request --finding \"<P0|P1|P2|P3:Title[|ref]>\" ...",
          "  Clean post-gate -> pairflow agent emit --kind convergence --summary \"<verdict>\""
        ].join("\n");

  if (lastEnvelope?.type === "HUMAN_REPLY") {
    const replyMessage =
      typeof payload?.message === "string"
        ? payload.message
        : "Human provided reply guidance.";
    return [
      `[pairflow] bubble=${input.bubbleId} review kickoff (reviewer).`,
      `State is RUNNING at round ${input.round}.`,
      `Human reply to your question:`,
      `  "${replyMessage}"`,
      authoritySection,
      "Resume reviewing the changes in this worktree against requirements.",
      guidance
    ].join("\n\n");
  }

  const implementerSummary =
    typeof payload?.summary === "string"
      ? payload.summary
      : "Implementer completed work.";

  return [
    `[pairflow] bubble=${input.bubbleId} review kickoff (reviewer).`,
    `State is RUNNING at round ${input.round}.`,
    `Implementer pass summary: ${implementerSummary}`,
    authoritySection,
    "Review the changes in this worktree against requirements.",
    guidance
  ].join("\n\n");
}

function composeMetaReviewerTurnPrompt(
  input: ComposeTurnPromptInput,
  authoritySection: string
): string {
  return [
    `[pairflow] bubble=${input.bubbleId} meta-review kickoff.`,
    `State is RUNNING at round ${input.round}.`,
    authoritySection,
    "Submit meta-review with:",
    `  pairflow agent emit --kind meta_review_result --round ${input.round} --recommendation approve|rework|inconclusive --summary "<verdict>" --report-json '<inline JSON>'`
  ].join("\n\n");
}

export function composeTurnPrompt(input: ComposeTurnPromptInput): string {
  const taskArtifactPath = join(
    input.worktreePath,
    ".pairflow",
    "bubbles",
    input.bubbleId,
    "artifacts",
    "task.md"
  );
  const authoritySection = buildAuthoritySection(input);

  if (input.activeRole === "implementer") {
    return composeImplementerTurnPrompt(input, authoritySection, taskArtifactPath);
  }

  if (input.activeRole === "reviewer") {
    return composeReviewerTurnPrompt(input, authoritySection);
  }

  return composeMetaReviewerTurnPrompt(input, authoritySection);
}
