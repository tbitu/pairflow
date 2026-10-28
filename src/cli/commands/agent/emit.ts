import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { AgentRole } from "../../../contracts/kernel/agentIdentity.js";
import type { Finding } from "../../../contracts/kernel/findings.js";
import {
  isPassIntent,
  type PassIntent
} from "../../../contracts/kernel/protocol.js";
import {
  getBubbleEmitHistoryPath,
  getRuntimeEmitHistoryPath,
  recordAgentEmitAttemptBestEffort
} from "../../../v11/infrastructure/artifact/actorProtocol/emitHistoryStore.js";
import { resolveBubbleById } from "../../../v11/infrastructure/executor/workspace/bubbleLookup.js";
import { resolveRepoPath } from "../../../v11/infrastructure/executor/workspace/repoResolution.js";
import {
  actorOutputKinds,
  isActorOutputKind,
  type ActorEmitInput,
  type ActorOutputKind
} from "../../../v11/application/actorProtocol/actorEmitContract.js";
import type { ConvergedStructuredFinding } from "../../../v11/shared/converged/convergedCommandTypes.js";
import {
  isConvergedStructuredFindingSeverity
} from "../../../v11/shared/converged/convergedCommandTypes.js";
import {
  buildEmitFailureHint,
  emitFailureFixTable,
  emitRecipeLocationLine
} from "../../../v11/shared/actorProtocol/emitFailureGuidance.js";
import {
  parseOptionalReworkTarget,
  parseRequiredSubmitReportJson,
  parseSubmitRecommendation,
  parseSubmitRound
} from "../../../v11/application/metaReview/metaReviewCliOptionValueReader.js";
import {
  buildMetaReviewSubmitUsageLine
} from "../../../v11/shared/metaReview/metaReviewSubmitGuidance.js";
import { emitActorProtocolFromWorkspace } from "../../../v11/application/actorProtocol/emitActorProtocol.js";
import {
  resolveActorEmitContextByBubbleId
} from "../../../v11/defaults/actorProtocol/actorEmitContextDefaults.js";
import {
  metaReviewDefaults
} from "../../../v11/defaults/metaReview/metaReviewDefaults.js";
import {
  PassValidationRunnerExecutionError,
  passValidationDefaults
} from "../../../v11/defaults/pass/passValidationCommandDefaults.js";
import {
  notifyMetaReviewerSubmissionRequest
} from "../../../v11/defaults/metaReviewGate/metaReviewGateApi.js";
import {
  metaReviewGateDependencyDefaults
} from "../../../v11/defaults/metaReviewGate/metaReviewGateCommandDefaults.js";
import {
  reviewerDeliveryDefaults
} from "../../../v11/defaults/reviewer/reviewerDeliveryDefaults.js";
import {
  convergedDependencyDefaults
} from "../../../v11/defaults/converged/convergedDependencyDefaults.js";
import {
  emitBubbleNotification
} from "../../../v11/infrastructure/channel/notifications.js";
import {
  emitBubbleLifecycleEventBestEffort
} from "../../../v11/defaults/metrics/bubbleEvents.js";
import {
  emitDeliveryNotificationAck,
  resolveDeliveryMessageRef
} from "../../../v11/infrastructure/channel/headless/headlessDelivery.js";
import {
  resolveMetaReviewerPaneWarning
} from "../../../v11/application/metaReviewGate/metaReviewGatePaneBinding.js";
import {
  resolveReviewerTestExecutionDirective
} from "../../../v11/infrastructure/artifact/reviewer/testEvidenceRuntime.js";
import { CliFindingParseError, parseCliFinding } from "./shared/findingParser.js";

export interface AgentEmitHelpCommandOptions {
  help: true;
}

export interface AgentEmitCommandOptions {
  help: false;
  input: ActorEmitInput;
}

export type ParsedAgentEmitCommandOptions =
  | AgentEmitHelpCommandOptions
  | AgentEmitCommandOptions;

const agentEmitOptionsInvalidReasonCode = "ACTOR_EMIT_OPTIONS_INVALID";
const agentEmitFindingsInvalidReasonCode = "ACTOR_EMIT_FINDINGS_INVALID";
const agentEmitInputExecutionIdMissingReasonCode =
  "ACTOR_EMIT_INPUT_EXECUTION_ID_MISSING";
const agentEmitForbiddenExecutionIdDerivationReasonCode =
  "ACTOR_EMIT_FORBIDDEN_EXECUTION_ID_DERIVATION";

const agentEmitParseOptions = {
  kind: {
    type: "string"
  },
  repo: {
    type: "string"
  },
  "bubble-id": {
    type: "string"
  },
  "handoff-id": {
    type: "string"
  },
  "execution-id": {
    type: "string"
  },
  "expected-role": {
    type: "string"
  },
  "expected-round": {
    type: "string"
  },
  "expected-state-fingerprint": {
    type: "string"
  },
  summary: {
    type: "string"
  },
  question: {
    type: "string"
  },
  intent: {
    type: "string"
  },
  finding: {
    type: "string",
    multiple: true
  },
  "no-findings": {
    type: "boolean"
  },
  round: {
    type: "string"
  },
  recommendation: {
    type: "string"
  },
  "rework-target-message": {
    type: "string"
  },
  "report-json": {
    type: "string"
  },
  ref: {
    type: "string",
    multiple: true
  },
  help: {
    type: "boolean",
    short: "h"
  }
} as const;

function invalidAgentEmitOptions(message: string): never {
  throw new Error(`${agentEmitOptionsInvalidReasonCode}: ${message}`);
}

function parseAgentRole(value: string | undefined): AgentRole | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    value === "implementer"
    || value === "reviewer"
    || value === "meta_reviewer"
  ) {
    return value;
  }
  return invalidAgentEmitOptions(
    "Invalid --expected-role value. Use one of: implementer, reviewer, meta_reviewer."
  );
}

function parseOptionalPositiveInteger(
  value: string | undefined,
  optionName: string
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return invalidAgentEmitOptions(`${optionName} must be a positive integer.`);
  }
  return parsed;
}

function parsePassFindings(rawFindings: string[]): Finding[] {
  return rawFindings.map((rawFinding) => {
    try {
      const parsedFinding = parseCliFinding(rawFinding);
      return {
        priority: parsedFinding.severity,
        severity: parsedFinding.severity,
        title: parsedFinding.title,
        timing: "later-hardening",
        layer: "L1",
        ...(parsedFinding.refs !== undefined ? { refs: parsedFinding.refs } : {})
      };
    } catch (error) {
      if (error instanceof CliFindingParseError) {
        throw new Error(`${agentEmitFindingsInvalidReasonCode}: ${error.message}`);
      }
      throw error;
    }
  });
}

function parseConvergedFindings(
  rawFindings: string[]
): ConvergedStructuredFinding[] {
  return rawFindings.map((rawFinding) => {
    try {
      const parsedFinding = parseCliFinding(rawFinding);
      if (!isConvergedStructuredFindingSeverity(parsedFinding.severity)) {
        throw new Error("Convergence findings support only P2/P3 severities.");
      }
      return {
        severity: parsedFinding.severity,
        title: parsedFinding.title,
        ...(parsedFinding.refs !== undefined ? { refs: parsedFinding.refs } : {})
      };
    } catch (error) {
      if (error instanceof CliFindingParseError) {
        throw new Error(`${agentEmitFindingsInvalidReasonCode}: ${error.message}`);
      }
      if (error instanceof Error) {
        throw new Error(`${agentEmitFindingsInvalidReasonCode}: ${error.message}`);
      }
      throw error;
    }
  });
}

function parseRequiredString(
  value: string | undefined,
  optionName: string
): string {
  if (value === undefined || value.trim().length === 0) {
    return invalidAgentEmitOptions(`Missing required option: ${optionName}`);
  }
  return value.trim();
}

function parseKind(value: string | undefined): ActorOutputKind {
  const kind = parseRequiredString(value, "--kind");
  if (!isActorOutputKind(kind)) {
    return invalidAgentEmitOptions(
      `Invalid --kind value. Use one of: ${actorOutputKinds.join(", ")}.`
    );
  }
  return kind;
}

function buildCommonInput(values: Record<string, unknown>): Omit<
  ActorEmitInput,
  | "kind"
  | "summary"
  | "question"
  | "intent"
  | "findings"
  | "no_findings"
  | "round"
  | "recommendation"
  | "rework_target_message"
  | "report_json"
> {
  const repo = parseRequiredString(values.repo as string | undefined, "--repo");
  const bubbleId = parseRequiredString(
    values["bubble-id"] as string | undefined,
    "--bubble-id"
  );
  const handoffId = parseRequiredString(
    values["handoff-id"] as string | undefined,
    "--handoff-id"
  );
  const executionId = parseRequiredExecutionId(values, handoffId);
  const expectedRole = parseAgentRole(values["expected-role"] as string | undefined);
  const expectedRound = parseOptionalPositiveInteger(
    values["expected-round"] as string | undefined,
    "--expected-round"
  );
  const expectedStateFingerprint =
    values["expected-state-fingerprint"] as string | undefined;
  const refs = (values.ref as string[] | undefined) ?? [];

  return {
    repo,
    bubble_id: bubbleId,
    handoff_id: handoffId,
    execution_id: executionId,
    refs,
    ...(expectedRole !== undefined ? { expected_role: expectedRole } : {}),
    ...(expectedRound !== undefined ? { expected_round: expectedRound } : {}),
    ...(expectedStateFingerprint !== undefined
      ? { expected_state_fingerprint: expectedStateFingerprint }
      : {})
  };
}

function parseRequiredExecutionId(
  values: Record<string, unknown>,
  handoffId: string
): string {
  const executionId = values["execution-id"] as string | undefined;
  if (executionId === undefined) {
    throw new Error(
      `${agentEmitInputExecutionIdMissingReasonCode}: Missing required option: --execution-id (handoff_id cannot be used to derive execution_id).`
    );
  }
  const normalizedExecutionId = executionId.trim();
  if (normalizedExecutionId.length === 0) {
    throw new Error(
      `${agentEmitForbiddenExecutionIdDerivationReasonCode}: --execution-id must be a non-empty explicit execution authority token; handoff_id cannot be used as a substitute.`
    );
  }
  if (normalizedExecutionId === handoffId) {
    throw new Error(
      `${agentEmitForbiddenExecutionIdDerivationReasonCode}: --execution-id must not equal --handoff-id; inferred execution authority is forbidden.`
    );
  }
  return normalizedExecutionId;
}

export function getAgentEmitHelpText(): string {
  return [
    "Usage:",
    '  pairflow agent emit --kind pass --repo <path> --bubble-id <id> --handoff-id <id> --execution-id <id> --summary "<text>" [--ref <artifact-path>]... [--intent <task|review|fix_request>] [--finding <P0|P1|P2|P3:Title[|ref1,ref2]>]... [--no-findings]',
    '  pairflow agent emit --kind human_question --repo <path> --bubble-id <id> --handoff-id <id> --execution-id <id> --question "<text>" [--ref <artifact-path>]...',
    '  pairflow agent emit --kind convergence --repo <path> --bubble-id <id> --handoff-id <id> --execution-id <id> --summary "<text>" [--ref <artifact-path>]... [--finding <P2|P3:Title[|ref1,ref2]>]...',
    `  ${buildMetaReviewSubmitUsageLine()}`,
    "",
    "Common options:",
    "  --kind <value>                 Required actor output kind",
    "  --repo <path>                  Required repository path",
    "  --bubble-id <id>               Required bubble id",
    "  --handoff-id <id>              Required canonical handoff id",
    "  --execution-id <id>            Required canonical execution-scoped id",
    "  --ref <path>                   Optional artifact reference (repeatable)",
    "  --expected-role <value>        Optional guard: implementer|reviewer|meta_reviewer",
    "  --expected-round <n>           Optional guard: active round",
    "  --expected-state-fingerprint <value>  Optional guard: active state fingerprint",
    "  -h, --help                     Show this help",
    "",
    "Authority (every emit, no exceptions):",
    "  Copy --handoff-id and --execution-id verbatim from `pairflow bubble status --id <id> --repo <path> --json`",
    "  (executionContext.handoffId / executionContext.executionId) immediately before every emit. Never construct,",
    "  guess, or reuse these tokens; they rotate on every round transition, convergence, meta-review transition and",
    "  human reply.",
    "",
    "Do I owe an emit? (read `pairflow bubble status --id <id> --repo <path> --json` first)",
    "  - No active `executionContext` (state WAITING_HUMAN, READY_FOR_HUMAN_APPROVAL, or an exhausted attempt)",
    "    -> there is nothing to emit; stop and wait for the next handoff.",
    "  - `active_role`/`executionContext.active_role` is not your role -> do not emit; the loop is waiting on the",
    "    other agent. A re-delivered or stale resume snapshot is not authority.",
    "",
    "Role to kind lock:",
    "  implementer -> pass | human_question        (findings flags are reviewer-only)",
    "  reviewer    -> pass | convergence | human_question",
    "  meta-reviewer -> meta_review_result only",
    "",
    "Implementer:",
    '  pairflow agent emit --kind pass --repo <repo> --bubble-id <id> --handoff-id <executionContext.handoffId> \\',
    '    --execution-id <executionContext.executionId> --summary "<what changed + validation ran>" \\',
    "    --ref .pairflow/evidence/lint.log --ref .pairflow/evidence/test.log",
    '  Blocked instead of a handoff: --kind human_question --question "<blocker>" (same authority flags).',
    "",
    "Reviewer (round >= severity_gate_round is post-gate):",
    '  finding at/above threshold  -> --kind pass --intent fix_request --finding "<P0|P1|P2|P3:Title|ref>"',
    "  findings, pre-gate          -> --kind pass --intent fix_request --finding ... (repeatable)",
    "  clean, pre-gate             -> --kind pass --intent review --no-findings   (bare flag)",
    '  clean, post-gate            -> --kind convergence --summary "<verdict>"',
    '  advisory-only, post-gate    -> --kind convergence --finding "<P2|P3:Title>"',
    "  clean/advisory, post-gate   -> --no-findings is forbidden; use --kind convergence",
    "  --finding and --no-findings are mutually exclusive; --intent task is implementer-only.",
    "",
    "Meta-review:",
    "  --report-json takes inline JSON text, never a file path. Required top-level keys: findings_claim_state,",
    "  findings_claim_source, findings_count - never nest them inside a `findings` entry. For recommendation=approve",
    "  add the split triplet findings_claimed_open_total / findings_blocking_open_total (0) / findings_advisory_open_total.",
    "",
    "Failure to fix (every rejected emit also prints the matching fix inline):",
    ...emitFailureFixTable.map(
      (row) => `  ${row.signature} -> ${row.fix}`
    ),
    "",
    "Recorded attempts and recipes:",
    "  Every attempt is logged to .pairflow/bubbles/<id>/emit-history.ndjson; summarize with `pairflow bubble emit-log`.",
    `  Per-case recipes and the full failure table: run \`pairflow agent emit --help\`, or ${emitRecipeLocationLine}.`,
    "",
    "Phase 5 note:",
    "  `pairflow pass`, `pairflow ask-human`, `pairflow converged`, and `orchestra` actor aliases were removed. Use `pairflow agent emit` only."
  ].join("\n");
}

export function parseAgentEmitCommandOptions(
  args: string[]
): ParsedAgentEmitCommandOptions {
  const parsed = parseAgentEmitArgs(args);
  if ((parsed.values.help ?? false) === true) {
    return { help: true };
  }

  const kind = parseKind(parsed.values.kind);
  const commonInput = buildCommonInput(parsed.values);

  if (kind === "pass") {
    const summary = parseRequiredString(
      parsed.values.summary,
      "--summary"
    );
    const intentRaw = parsed.values.intent;
    let intent: PassIntent | undefined;
    if (intentRaw !== undefined) {
      if (!isPassIntent(intentRaw)) {
        return invalidAgentEmitOptions(
          "Invalid --intent value. Use one of: task, review, fix_request."
        );
      }
      intent = intentRaw;
    }
    const findings = parsePassFindings(parsed.values.finding ?? []);
    const noFindings = parsed.values["no-findings"] ?? false;

    return {
      help: false,
      input: {
        kind,
        ...commonInput,
        summary,
        ...(intent !== undefined ? { intent } : {}),
        ...(findings.length > 0 ? { findings } : {}),
        ...(noFindings ? { no_findings: true } : {})
      }
    };
  }

  if (kind === "human_question") {
    return {
      help: false,
      input: {
        kind,
        ...commonInput,
        question: parseRequiredString(
          parsed.values.question,
          "--question"
        )
      }
    };
  }

  if (kind === "convergence") {
    const findings = parseConvergedFindings(parsed.values.finding ?? []);
    return {
      help: false,
      input: {
        kind,
        ...commonInput,
        summary: parseRequiredString(
          parsed.values.summary,
          "--summary"
        ),
        ...(findings.length > 0 ? { findings } : {})
      }
    };
  }

  return {
    help: false,
    input: {
      kind,
      ...commonInput,
      round: parseSubmitRound(parsed.values.round),
      recommendation: parseSubmitRecommendation(parsed.values.recommendation),
      summary: parseRequiredString(
        parsed.values.summary,
        "--summary"
      ),
      rework_target_message: parseOptionalReworkTarget(parsed.values["rework-target-message"]),
      report_json: parseRequiredSubmitReportJson(parsed.values["report-json"])
    }
  };
}

function parseAgentEmitArgs(args: string[]) {
  try {
    return parseArgs({
      args,
      options: agentEmitParseOptions,
      strict: true,
      allowPositionals: false
    });
  } catch (error) {
    if (error instanceof Error) {
      throw new Error(`${agentEmitOptionsInvalidReasonCode}: ${error.message}`);
    }
    throw error;
  }
}

function extractEmitAttemptMetadata(args: string[]): {
  bubbleId?: string | undefined;
  repo?: string | undefined;
  kind?: string | undefined;
  role?: string | undefined;
} {
  const meta: {
    bubbleId?: string | undefined;
    repo?: string | undefined;
    kind?: string | undefined;
    role?: string | undefined;
  } = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (typeof arg !== "string") {
      continue;
    }
    if (arg === "--bubble-id" && i + 1 < args.length) {
      const next = args[i + 1];
      if (typeof next === "string") {
        meta.bubbleId = next;
      }
    } else if (arg.startsWith("--bubble-id=")) {
      meta.bubbleId = arg.slice("--bubble-id=".length);
    } else if (arg === "--repo" && i + 1 < args.length) {
      const next = args[i + 1];
      if (typeof next === "string") {
        meta.repo = next;
      }
    } else if (arg.startsWith("--repo=")) {
      meta.repo = arg.slice("--repo=".length);
    } else if (arg === "--kind" && i + 1 < args.length) {
      const next = args[i + 1];
      if (typeof next === "string") {
        meta.kind = next;
      }
    } else if (arg.startsWith("--kind=")) {
      meta.kind = arg.slice("--kind=".length);
    } else if (arg === "--expected-role" && i + 1 < args.length) {
      const next = args[i + 1];
      if (typeof next === "string") {
        meta.role = next;
      }
    } else if (arg.startsWith("--expected-role=")) {
      meta.role = arg.slice("--expected-role=".length);
    }
  }
  return meta;
}

export async function resolveEmitHistoryTargetPath(
  repoPath?: string,
  bubbleId?: string,
  cwd: string = process.cwd()
): Promise<string | undefined> {
  const trimmedBubbleId = bubbleId?.trim();

  if (trimmedBubbleId && trimmedBubbleId.length > 0) {
    try {
      const resolvedBubble = await resolveBubbleById({
        bubbleId: trimmedBubbleId,
        ...(repoPath !== undefined ? { repoPath } : {}),
        cwd
      });
      return getBubbleEmitHistoryPath(resolvedBubble.bubblePaths.bubbleDir);
    } catch {
      if (repoPath !== undefined) {
        try {
          const resolvedBubble = await resolveBubbleById({
            bubbleId: trimmedBubbleId,
            cwd
          });
          return getBubbleEmitHistoryPath(resolvedBubble.bubblePaths.bubbleDir);
        } catch {
          // ignore
        }
      }
    }
  }

  try {
    const resolvedRepo = await resolveRepoPath({
      ...(repoPath !== undefined ? { repoPath } : {}),
      cwd
    });
    if (trimmedBubbleId && trimmedBubbleId.length > 0) {
      return getBubbleEmitHistoryPath(
        join(resolvedRepo, ".pairflow", "bubbles", trimmedBubbleId)
      );
    }
    return getRuntimeEmitHistoryPath(join(resolvedRepo, ".pairflow", "runtime"));
  } catch {
    if (repoPath !== undefined) {
      try {
        const resolvedRepo = await resolveRepoPath({ cwd });
        if (trimmedBubbleId && trimmedBubbleId.length > 0) {
          return getBubbleEmitHistoryPath(
            join(resolvedRepo, ".pairflow", "bubbles", trimmedBubbleId)
          );
        }
        return getRuntimeEmitHistoryPath(join(resolvedRepo, ".pairflow", "runtime"));
      } catch {
        // ignore
      }
    }
  }

  return undefined;
}

export async function runAgentEmitCommand(
  args: string[]
): Promise<ReturnType<typeof emitActorProtocolFromWorkspace> | null> {
  const startTime = Date.now();
  const attemptMeta = extractEmitAttemptMetadata(args);

  try {
    const parsed = parseAgentEmitCommandOptions(args);
    if (parsed.help) {
      return null;
    }
    const authoritativeContext = await resolveActorEmitContextByBubbleId({
      bubbleId: parsed.input.bubble_id,
      repoPath: parsed.input.repo
    });
    const dependencies = {
      askHuman: {
        emitDeliveryNotificationAck,
        emitBubbleNotification,
        resolveDeliveryMessageRef,
        emitBubbleLifecycleEventBestEffort
      },
      pass: {
        emitDeliveryNotificationAck:
          reviewerDeliveryDefaults.emitDeliveryNotificationAck,
        refreshReviewerContext: reviewerDeliveryDefaults.refreshReviewerContext,
        readReviewerBriefArtifact:
          reviewerDeliveryDefaults.readReviewerBriefArtifact,
        readReviewerFocusArtifact:
          reviewerDeliveryDefaults.readReviewerFocusArtifact,
        resolveDeliveryMessageRef:
          reviewerDeliveryDefaults.resolveDeliveryMessageRef,
        verifyImplementerTestEvidence:
          reviewerDeliveryDefaults.verifyImplementerTestEvidence,
        writeReviewerTestEvidenceArtifact:
          reviewerDeliveryDefaults.writeReviewerTestEvidenceArtifact,
        resolveReviewerTestExecutionDirectiveFromArtifact:
          reviewerDeliveryDefaults.resolveReviewerTestExecutionDirectiveFromArtifact,
        readDocContractGateArtifact:
          passValidationDefaults.readDocContractGateArtifact,
        resolveDocContractGateArtifactPath:
          passValidationDefaults.resolveDocContractGateArtifactPath,
        writeDocContractGateArtifact:
          passValidationDefaults.writeDocContractGateArtifact,
        writeReviewVerificationArtifactAtomic:
          passValidationDefaults.writeReviewVerificationArtifactAtomic,
        resolveReviewVerificationInputFromRefs:
          passValidationDefaults.resolveReviewVerificationInputFromRefs,
        resolvePassValidationPolicy:
          passValidationDefaults.resolvePassValidationPolicy,
        runPassValidationCommand:
          passValidationDefaults.runPassValidationCommand,
        buildPassValidationEvidenceArtifact:
          passValidationDefaults.buildPassValidationEvidenceArtifact,
        createPassValidationReviewerDirective:
          passValidationDefaults.createPassValidationReviewerDirective,
        resolvePassValidationArtifactPath:
          passValidationDefaults.resolvePassValidationArtifactPath,
        resolvePassValidationReviewerCompatibilityArtifactPath:
          passValidationDefaults.resolvePassValidationReviewerCompatibilityArtifactPath,
        isPassValidationRunnerExecutionError: (
          error: unknown
        ): error is PassValidationRunnerExecutionError =>
          error instanceof PassValidationRunnerExecutionError,
        writePassValidationEvidenceArtifact:
          passValidationDefaults.writePassValidationEvidenceArtifact,
        writePassValidationReviewerCompatibilityArtifact:
          passValidationDefaults.writePassValidationReviewerCompatibilityArtifact
      },
      convergence: {
        readTranscriptEnvelopes:
          convergedDependencyDefaults.flow.readTranscriptEnvelopes,
        resolveBubbleFromWorkspaceCwd:
          convergedDependencyDefaults.routing.resolveBubbleFromWorkspaceCwd,
        ensureBubbleInstanceIdForMutation:
          convergedDependencyDefaults.routing.ensureBubbleInstanceIdForMutation,
        readStateSnapshot:
          convergedDependencyDefaults.routing.readStateSnapshot,
        appendProtocolEnvelope:
          convergedDependencyDefaults.execution.appendProtocolEnvelope,
        emitDeliveryNotificationAck:
          convergedDependencyDefaults.execution.emitDeliveryNotificationAck,
        emitBubbleNotification:
          convergedDependencyDefaults.execution.emitBubbleNotification,
        resolveDeliveryMessageRef:
          convergedDependencyDefaults.execution.resolveDeliveryMessageRef,
        gateEmitDeliveryNotificationAck:
          convergedDependencyDefaults.gateDelivery.emitDeliveryNotificationAck,
        gateResolveDeliveryMessageRef:
          convergedDependencyDefaults.gateDelivery.resolveDeliveryMessageRef,
        readDocContractGateArtifact:
          convergedDependencyDefaults.validation.readDocContractGateArtifact,
        readReviewVerificationArtifactStatus:
          convergedDependencyDefaults.validation.readReviewVerificationArtifactStatus,
        resolveDocContractGateArtifactPath:
          convergedDependencyDefaults.validation.resolveDocContractGateArtifactPath,
        writeSummaryVerifierConsistencyGateArtifact:
          convergedDependencyDefaults.validation.writeSummaryVerifierConsistencyGateArtifact,
        assessPairflowCommandPath:
          convergedDependencyDefaults.finalization.assessPairflowCommandPath,
        resolveReviewerTestExecutionDirective
      },
      metaReview: {
        readFile,
        emitDeliveryNotification: metaReviewDefaults.emitDeliveryNotificationAck,
        buildDeliveryMessageRef: metaReviewDefaults.resolveDeliveryMessageRef,
        readRuntimeSessionsRegistry: metaReviewDefaults.readRuntimeSessionsRegistry,
        readTranscriptEnvelopes:
          metaReviewGateDependencyDefaults.readTranscriptEnvelopes,
        setMetaReviewerPaneBinding:
          metaReviewGateDependencyDefaults.setMetaReviewerPaneBinding,
        notifyMetaReviewerSubmissionRequest:
          notifyMetaReviewerSubmissionRequest,
        resolveMetaReviewerPaneWarning,
        runMetaReviewApproveValidationCommand:
          metaReviewDefaults.runPassValidationCommand,
        runtime: metaReviewGateDependencyDefaults.runtime
      }
    } as const;
    const result = await emitActorProtocolFromWorkspace(
      {
        input: parsed.input,
        authoritativeContext
      },
      dependencies
    );

    const targetLogPath = getBubbleEmitHistoryPath(
      authoritativeContext.resolved.bubblePaths.bubbleDir
    );

    await recordAgentEmitAttemptBestEffort({
      targetPath: targetLogPath,
      entry: {
        ts: new Date().toISOString(),
        bubble_id: parsed.input.bubble_id,
        repo: parsed.input.repo,
        role: authoritativeContext.expected_role ?? attemptMeta.role ?? null,
        kind: parsed.input.kind,
        status: "success",
        args,
        duration_ms: Date.now() - startTime
      }
    });

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    const targetLogPath = await resolveEmitHistoryTargetPath(
      attemptMeta.repo,
      attemptMeta.bubbleId
    );
    await recordAgentEmitAttemptBestEffort({
      targetPath: targetLogPath,
      entry: {
        ts: new Date().toISOString(),
        bubble_id: attemptMeta.bubbleId ?? null,
        repo: attemptMeta.repo ?? null,
        role: attemptMeta.role ?? null,
        kind: attemptMeta.kind ?? null,
        status: "rejected",
        error_reason: errorMessage,
        args,
        duration_ms: Date.now() - startTime
      }
    });
    // Self-teaching: the recorded `error_reason` above stays the raw signature (so
    // `pairflow bubble emit-log` keeps grouping by the same key), but the message the
    // agent actually sees carries the mapped fix plus the recipe pointer. This is the
    // difference between the agent retrying correctly and reverse-engineering the
    // contract from the source tree.
    if (error instanceof Error && !error.message.includes("Fix: ")) {
      error.message = `${error.message}${buildEmitFailureHint(errorMessage)}`;
    }
    throw error;
  }
}
