import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  AgentRunnerBridgeInput,
  AgentRunnerCommandIdentity,
  AgentRunnerContinuationPayload
} from "../../../../../src/v11/shared/planWatchRunner/agentRunnerBridgeContract.js";
import {
  buildDshRunnerArgs,
  createDshPlanWatchRunnerBackendAdapter,
  dshPlanWatchRunnerBackendAdapter,
  validateContinuationPayload
} from "../../../../../src/v11/infrastructure/executor/planWatch/dsh/dshAgentRunnerBridge.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  );
});

function payload(): AgentRunnerContinuationPayload {
  return {
    kind: "pairflow.execute_pairflow_plan.continuation",
    workflow: "ExecutePairflowPlan",
    invocation_id: "invocation-001",
    plan_path: "/repo/plans/local-plan-watch-plan-v1.md",
    repo_path: "/repo",
    triggered_at: "2026-05-01T10:00:00.000Z",
    trigger: {
      source: "test",
      reason: "bubble_passed",
      observedAt: "2026-05-01T09:59:00.000Z",
      refs: ["bubble:demo"]
    }
  };
}

function input(): AgentRunnerBridgeInput {
  return {
    planPath: "/repo/plans/local-plan-watch-plan-v1.md",
    repoPath: "/repo",
    invocationId: "invocation-001",
    now: new Date("2026-05-01T10:00:00.000Z"),
    trigger: {
      source: "test",
      reason: "bubble_passed",
      observedAt: "2026-05-01T09:59:00.000Z",
      refs: ["bubble:demo"]
    }
  };
}

function command(): AgentRunnerCommandIdentity {
  return {
    command: "dsh",
    args: ["--profile", "headless", "--patch", "/tmp/patch.yml", "--json", "task"],
    cwd: "/repo",
    inputMode: "none",
    idleTimeoutMs: 5000,
    envKeys: ["DSH_PERMISSION_MODE", "DSH_TELEMETRY_DISABLED", "LMSTUDIO_API_KEY"]
  };
}

async function createArtifactDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pairflow-dsh-runner-"));
  tempDirs.push(dir);
  return dir;
}

describe("buildDshRunnerArgs", () => {
  it("uses headless profile with Cordis patch and JSON output", () => {
    const args = buildDshRunnerArgs({
      payload: payload(),
      patchFilePath: "/tmp/dsh-patch.yml"
    });
    expect(args.slice(0, 5)).toEqual([
      "--profile",
      "headless",
      "--patch",
      "/tmp/dsh-patch.yml",
      "--json"
    ]);
    expect(args.join(" ")).toContain("ExecutePairflowPlan");
    expect(args.join(" ")).toContain("settled_checkpoint|human_checkpoint|blocked");
  });
});

describe("validateContinuationPayload", () => {
  it("accepts an ExecutePairflowPlan continuation", () => {
    expect(validateContinuationPayload(payload())).toBeUndefined();
  });

  it("rejects non-ExecutePairflowPlan workflows", () => {
    expect(
      validateContinuationPayload({ ...payload(), workflow: "OtherWorkflow" })
    ).toBe("PLAN_WATCH_RUNNER_WORKFLOW_UNSUPPORTED");
  });
});

describe("dshPlanWatchRunnerBackendAdapter", () => {
  it("prepares a dsh headless invocation with inputMode none and patch file", async () => {
    const artifactDir = await createArtifactDir();
    const adapter = createDshPlanWatchRunnerBackendAdapter({
      prepareRunnerFiles: async () => ({
        artifactDir,
        artifactDirRef: ".pairflow/runtime/plan-watch/agent-runner/artifacts",
        schemaFilePath: join(artifactDir, "structured-output.schema.json"),
        metadataFilePath: join(artifactDir, "metadata.json"),
        eventsFilePath: join(artifactDir, "events.ndjson"),
        timelineFilePath: join(artifactDir, "timeline.ndjson")
      })
    });
    const prepared = await adapter.prepareInvocationConfig({
      input: input(),
      config: {},
      payload: payload(),
      pathExists: async () => true,
      startedAt: "2026-05-01T10:00:00.000Z"
    });

    expect(prepared.ok).toBe(true);
    if (!prepared.ok) {
      return;
    }
    expect(prepared.config.backend).toBe("dsh");
    expect(prepared.config.command).toBe("dsh");
    expect(prepared.config.inputMode).toBe("none");
    expect(prepared.config.cwd).toBe("/repo");
    expect(prepared.config.args?.[0]).toBe("--profile");
    expect(prepared.config.args?.[1]).toBe("headless");
    expect(prepared.config.args).toContain("--patch");
    expect(prepared.config.args).toContain("--json");
    expect(prepared.config.env?.DSH_PERMISSION_MODE).toBe("danger-full-access");
  });

  it("classifies a settled checkpoint from stdout JSONL + final text event schema object", async () => {
    const artifactDir = await createArtifactDir();
    const result = await dshPlanWatchRunnerBackendAdapter.classifyProcessResult({
      input: input(),
      processResult: {
        exitCode: 0,
        stdout: [
          '{"type":"session","sessionId":"sess_01"}',
          '{"type":"text","text":"{\\"status\\":\\"settled_checkpoint\\",\\"reason_code\\":\\"PLAN_SETTLED\\",\\"summary\\":\\"done\\",\\"changed_artifacts\\":null,\\"route_ledger_summary\\":null}"}'
        ].join("\n"),
        stderr: ""
      },
      startedAt: "2026-05-01T10:00:00.000Z",
      completedAt: "2026-05-01T10:00:05.000Z",
      command: command(),
      payload: payload(),
      config: {
        backend: "dsh",
        command: "dsh",
        args: ["--profile", "headless", "--patch", "/tmp/patch.yml", "--json", "task"],
        cwd: "/repo",
        inputMode: "none",
        runnerArtifactFiles: {
          artifactDir,
          artifactDirRef: artifactDir,
          schemaFilePath: join(artifactDir, "structured-output.schema.json"),
          metadataFilePath: join(artifactDir, "metadata.json"),
          eventsFilePath: join(artifactDir, "events.ndjson"),
          timelineFilePath: join(artifactDir, "timeline.ndjson")
        }
      }
    });

    expect(result.status).toBe("settled_checkpoint");
    expect(result.reasonCode).toBe("PLAN_SETTLED");
    expect(result.runnerSummary).toBe("done");
    expect(result.dshSessionId).toBe("sess_01");
    expect(result.exitCode).toBe(0);
  });

  it("fails closed with AGENT_RUNNER_OUTPUT_INVALID when stdout lacks a schema object", async () => {
    const artifactDir = await createArtifactDir();
    const result = await dshPlanWatchRunnerBackendAdapter.classifyProcessResult({
      input: input(),
      processResult: {
        exitCode: 0,
        stdout: '{"type":"text","text":"no final envelope"}',
        stderr: ""
      },
      startedAt: "2026-05-01T10:00:00.000Z",
      completedAt: "2026-05-01T10:00:05.000Z",
      command: command(),
      payload: payload(),
      config: {
        backend: "dsh",
        command: "dsh",
        args: ["--profile", "headless"],
        cwd: "/repo",
        inputMode: "none",
        runnerArtifactFiles: {
          artifactDir,
          artifactDirRef: artifactDir,
          schemaFilePath: join(artifactDir, "structured-output.schema.json"),
          metadataFilePath: join(artifactDir, "metadata.json"),
          eventsFilePath: join(artifactDir, "events.ndjson"),
          timelineFilePath: join(artifactDir, "timeline.ndjson")
        }
      }
    });

    expect(result.status).toBe("blocked");
    expect(result.reasonCode).toBe("AGENT_RUNNER_OUTPUT_INVALID");
  });
});
