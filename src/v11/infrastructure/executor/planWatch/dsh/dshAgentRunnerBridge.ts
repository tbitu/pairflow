import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import type {
  AgentRunnerBuiltInBackendAdapter,
  AgentRunnerBridgeFailureReasonCode,
  AgentRunnerContinuationPayload,
  AgentRunnerArtifactFiles
} from "../../../../shared/planWatchRunner/agentRunnerBridgeContract.js";
import { buildDshCordisPatchYaml } from "../../../../shared/command/agentCommand.js";
import { prepareOpencodeRunnerArtifacts } from "../opencode/opencodeAgentRunnerArtifacts.js";
import { classifyDshEventsProcessResult } from "./dshAgentRunnerBridgeResult.js";

export const DSH_PLAN_WATCH_RUNNER_BACKEND = "dsh";

export async function prepareDshRunnerFiles(
  payload: AgentRunnerContinuationPayload,
  startedAt = new Date().toISOString()
): Promise<AgentRunnerArtifactFiles> {
  return prepareOpencodeRunnerArtifacts({
    payload,
    startedAt,
    mode: "dsh_jsonl"
  });
}

/**
 * Headless plan-watch invocation: `dsh --profile headless [--patch <patch>] --json <prompt>`
 * emits newline-delimited JSON events on stdout and exits 0 on completion.
 */
export function buildDshRunnerArgs(input: {
  payload: AgentRunnerContinuationPayload;
  patchFilePath?: string | undefined;
}): string[] {
  const args = ["--profile", "headless"];
  if (input.patchFilePath !== undefined && input.patchFilePath.trim().length > 0) {
    args.push("--patch", input.patchFilePath.trim());
  }
  args.push("--json", buildExecutePairflowPlanPrompt(input.payload));
  return args;
}

export function validateContinuationPayload(
  payload: AgentRunnerContinuationPayload
): AgentRunnerBridgeFailureReasonCode | undefined {
  if (payload.workflow !== "ExecutePairflowPlan") {
    return "PLAN_WATCH_RUNNER_WORKFLOW_UNSUPPORTED";
  }
  if (
    payload.kind !== "pairflow.execute_pairflow_plan.continuation"
    || !nonEmptyString(payload.invocation_id)
    || !nonEmptyString(payload.plan_path)
    || !nonEmptyString(payload.repo_path)
    || !nonEmptyString(payload.triggered_at)
    || Number.isNaN(Date.parse(payload.triggered_at))
    || !isRecord(payload.trigger)
  ) {
    return "PLAN_WATCH_RUNNER_PAYLOAD_INVALID";
  }
  return undefined;
}

export function isUnavailableExecutableError(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") {
      return true;
    }
  }
  return false;
}

export function createDshPlanWatchRunnerBackendAdapter(input: {
  prepareRunnerFiles?: typeof prepareDshRunnerFiles | undefined;
} = {}): AgentRunnerBuiltInBackendAdapter {
  const prepareRunnerFiles = input.prepareRunnerFiles ?? prepareDshRunnerFiles;
  return {
    backend: DSH_PLAN_WATCH_RUNNER_BACKEND,
    async prepareInvocationConfig(input) {
      const payloadValidation = validateContinuationPayload(input.payload);
      if (payloadValidation !== undefined) {
        return {
          ok: false,
          reasonCode: payloadValidation,
          payload: input.payload
        };
      }

      if (!(await input.pathExists(input.payload.repo_path))) {
        return {
          ok: false,
          reasonCode: "PLAN_WATCH_REPO_PATH_UNAVAILABLE",
          payload: input.payload
        };
      }
      if (!(await input.pathExists(input.payload.plan_path))) {
        return {
          ok: false,
          reasonCode: "PLAN_WATCH_PLAN_PATH_UNAVAILABLE",
          payload: input.payload
        };
      }

      let runnerArtifactFiles: AgentRunnerArtifactFiles;
      let patchFilePath: string;
      try {
        runnerArtifactFiles = await prepareRunnerFiles(
          input.payload,
          input.startedAt
        );
        patchFilePath = join(runnerArtifactFiles.artifactDir, "dsh-patch.yml");
        await writeFile(
          patchFilePath,
          `${buildDshCordisPatchYaml(process.env.PAIRFLOW_DSH_MODEL)}\n`,
          "utf8"
        );
      } catch (error) {
        return {
          ok: false,
          reasonCode: "PLAN_WATCH_RUNNER_FILE_IO_FAILED",
          stderr: error instanceof Error ? error.message : String(error),
          payload: input.payload
        };
      }

      return {
        ok: true,
        config: {
          ...input.config,
          backend: DSH_PLAN_WATCH_RUNNER_BACKEND,
          command: input.config.command?.trim() || "dsh",
          args: buildDshRunnerArgs({
            payload: input.payload,
            patchFilePath
          }),
          cwd: input.payload.repo_path,
          env: {
            ...input.config.env,
            DSH_PERMISSION_MODE: "danger-full-access",
            DSH_TELEMETRY_DISABLED: "1",
            LMSTUDIO_API_KEY: process.env.LMSTUDIO_API_KEY || "lm-studio"
          },
          runnerArtifactFiles,
          inputMode: "none"
        }
      };
    },
    async classifyProcessResult(input) {
      const runnerArtifactFiles = input.config.runnerArtifactFiles;
      if (runnerArtifactFiles === undefined) {
        return {
          status: "blocked",
          invocationId: input.input.invocationId,
          startedAt: input.startedAt,
          completedAt: input.completedAt,
          reasonCode: "PLAN_WATCH_RUNNER_FILE_IO_FAILED",
          command: input.command,
          failureStage: "precondition",
          exitCode: input.processResult.exitCode,
          stdout: input.processResult.stdout,
          stderr: "dsh runner artifact files were not prepared.",
          payload: input.payload
        };
      }
      return classifyDshEventsProcessResult({
        input: input.input,
        processResult: input.processResult,
        startedAt: input.startedAt,
        completedAt: input.completedAt,
        command: input.command,
        payload: input.payload,
        artifactFiles: runnerArtifactFiles
      });
    },
    classifySpawnErrorReasonCode(input) {
      return isUnavailableExecutableError(input.error)
        ? "PLAN_WATCH_RUNNER_EXECUTABLE_UNAVAILABLE"
        : undefined;
    }
  };
}

export const dshPlanWatchRunnerBackendAdapter =
  createDshPlanWatchRunnerBackendAdapter();

function buildExecutePairflowPlanPrompt(
  payload: AgentRunnerContinuationPayload
): string {
  return [
    "Use the ExecutePairflowPlan skill for this local Pairflow plan-watch continuation.",
    `Repository path: ${payload.repo_path}`,
    `Plan path: ${payload.plan_path}`,
    "Treat the plan file and repo-local plan/task/bubble metadata as the routing authority.",
    "Do not treat plan-watch trigger or ledger evidence as route, lifecycle, approval, or bubble-linkage authority.",
    "",
    "When you stop, end your run by emitting exactly one JSON object on its own final line matching this schema:",
    '{"status":"settled_checkpoint|human_checkpoint|blocked","reason_code":"...","summary":"..."|null,"changed_artifacts":["..."]|null,"route_ledger_summary":"..."|null}'
  ].join("\n");
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
