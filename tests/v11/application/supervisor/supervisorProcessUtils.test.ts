import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  classifyAgentEventKind,
  cleanupSupervisorPidFile,
  isSupervisorRunning,
  terminateSupervisorProcess,
  writeSupervisorHeartbeatFile,
  writeSupervisorPidFile
} from "../../../../src/v11/application/supervisor/supervisorProcessUtils.js";

const TEST_DIR = "/tmp/pairflow-test-proc-utils";

describe("supervisorProcessUtils", () => {
  beforeEach(async () => {
    await mkdir(join(TEST_DIR, ".pairflow", "bubbles", "b_util_01"), {
      recursive: true
    });
  });

  afterEach(async () => {
    await rm(TEST_DIR, { recursive: true, force: true });
  });

  it("classifies agent event kinds correctly", () => {
    expect(classifyAgentEventKind({ type: "thought", text: "Thinking" })).toBe("thought");
    expect(classifyAgentEventKind({ type: "reasoning_step" })).toBe("thought");
    expect(classifyAgentEventKind({ type: "tool_call", name: "bash" })).toBe("tool_call");
    expect(classifyAgentEventKind({ type: "invoke_tool" })).toBe("tool_call");
    expect(classifyAgentEventKind({ type: "tool_result", output: "ok" })).toBe("tool_result");
    expect(classifyAgentEventKind({ type: "output_message" })).toBe("tool_result");
    expect(classifyAgentEventKind({ type: "error", message: "fail" })).toBe("error");
    expect(classifyAgentEventKind({ type: "unknown" })).toBe("thought");
  });

  it("writes and cleans up supervisor PID file", async () => {
    await writeSupervisorPidFile(TEST_DIR, "b_util_01");

    const pidPath = join(TEST_DIR, ".pairflow", "bubbles", "b_util_01", "supervisor.pid");
    const writtenPid = await readFile(pidPath, "utf-8");
    expect(writtenPid).toBe(String(process.pid));

    await cleanupSupervisorPidFile(TEST_DIR, "b_util_01");
    await expect(readFile(pidPath, "utf-8")).rejects.toThrow();
  });

  it("writes heartbeat file accurately", async () => {
    await writeSupervisorHeartbeatFile(TEST_DIR, {
      timestamp: "2026-10-28T12:00:00Z",
      bubbleId: "b_util_01",
      role: "implementer",
      round: 1,
      step: 3,
      status: "running"
    });

    const heartbeatPath = join(
      TEST_DIR,
      ".pairflow",
      "bubbles",
      "b_util_01",
      "supervisor-heartbeat.json"
    );
    const raw = await readFile(heartbeatPath, "utf-8");
    const content = JSON.parse(raw) as {
      bubbleId: string;
      role: string;
      status: string;
      step: number;
    };
    expect(content.bubbleId).toBe("b_util_01");
    expect(content.role).toBe("implementer");
    expect(content.status).toBe("running");
    expect(content.step).toBe(3);
  });

  it("terminates supervisor process if pid file exists", async () => {
    const pidPath = join(TEST_DIR, ".pairflow", "bubbles", "b_util_01", "supervisor.pid");
    await writeFile(pidPath, "12345", "utf-8");

    const killSpy = vi.fn();
    const terminated = await terminateSupervisorProcess(TEST_DIR, "b_util_01", killSpy);
    expect(terminated).toBe(true);
    expect(killSpy).toHaveBeenCalledWith(12345, "SIGTERM");

    await expect(readFile(pidPath, "utf-8")).rejects.toThrow();

    const notFound = await terminateSupervisorProcess(TEST_DIR, "b_util_nonexistent", killSpy);
    expect(notFound).toBe(false);
  });

  it("checks isSupervisorRunning and cleans up stale PID if process is dead", async () => {
    const pidPath = join(TEST_DIR, ".pairflow", "bubbles", "b_util_01", "supervisor.pid");
    // Write own PID (which is alive)
    await writeFile(pidPath, String(process.pid), "utf-8");
    const running = await isSupervisorRunning(TEST_DIR, "b_util_01");
    expect(running).toBe(true);

    // Write a dead PID (e.g. 99999999)
    await writeFile(pidPath, "99999999", "utf-8");
    const deadRunning = await isSupervisorRunning(TEST_DIR, "b_util_01");
    expect(deadRunning).toBe(false);

    // Stale PID file should have been cleaned up
    await expect(readFile(pidPath, "utf-8")).rejects.toThrow();
  });
});
