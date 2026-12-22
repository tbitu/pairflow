import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type SupervisorEventKind =
  | "thought"
  | "tool_call"
  | "tool_result"
  | "status"
  | "error";

export function classifyAgentEventKind(
  event: Record<string, unknown>
): SupervisorEventKind {
  const type = typeof event.type === "string" ? event.type.toLowerCase() : "";
  if (type.includes("thought") || type.includes("reasoning")) {
    return "thought";
  }
  if (type.includes("call") || type.includes("invoke")) {
    return "tool_call";
  }
  if (type.includes("result") || type.includes("output")) {
    return "tool_result";
  }
  if (type.includes("error") || type.includes("fail")) {
    return "error";
  }
  return "thought";
}

export interface SupervisorHeartbeatPayload {
  timestamp: string;
  bubbleId: string;
  role: string;
  round: number;
  step: number;
  status: "running" | "idle" | "stopped";
  model?: string | undefined;
}

export async function writeSupervisorPidFile(
  baseDir: string,
  bubbleId: string
): Promise<void> {
  const pidPath = join(
    baseDir,
    ".pairflow",
    "bubbles",
    bubbleId,
    "supervisor.pid"
  );
  try {
    await writeFile(pidPath, String(process.pid), "utf-8");
  } catch {
    // Ignored
  }
}

export async function cleanupSupervisorPidFile(
  baseDir: string,
  bubbleId: string
): Promise<void> {
  const pidPath = join(
    baseDir,
    ".pairflow",
    "bubbles",
    bubbleId,
    "supervisor.pid"
  );
  const directPidPath = join(baseDir, "supervisor.pid");
  try {
    await rm(pidPath, { force: true });
  } catch {
    // Ignored
  }
  try {
    await rm(directPidPath, { force: true });
  } catch {
    // Ignored
  }
}

export async function writeSupervisorHeartbeatFile(
  baseDir: string,
  heartbeat: SupervisorHeartbeatPayload
): Promise<void> {
  const heartbeatPath = join(
    baseDir,
    ".pairflow",
    "bubbles",
    heartbeat.bubbleId,
    "supervisor-heartbeat.json"
  );
  try {
    await writeFile(
      heartbeatPath,
      JSON.stringify(heartbeat, null, 2),
      "utf-8"
    );
  } catch {
    // Ignored
  }
}

export async function isSupervisorRunning(
  baseDir: string,
  bubbleId: string
): Promise<boolean> {
  const directPidPath = join(baseDir, "supervisor.pid");
  const nestedPidPath = join(
    baseDir,
    ".pairflow",
    "bubbles",
    bubbleId,
    "supervisor.pid"
  );
  for (const pidPath of [nestedPidPath, directPidPath]) {
    try {
      const raw = await readFile(pidPath, "utf-8");
      const pid = parseInt(raw.trim(), 10);
      if (Number.isNaN(pid) || pid <= 0) {
        await rm(pidPath, { force: true }).catch(() => {});
        continue;
      }
      try {
        process.kill(pid, 0);
        return true;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "ESRCH") {
          await rm(pidPath, { force: true }).catch(() => {});
        } else if (code === "EPERM") {
          return true;
        }
      }
    } catch {
      // Try next
    }
  }
  return false;
}

export async function terminateSupervisorProcess(
  baseDir: string,
  bubbleId: string,
  killFn: (pid: number, signal: NodeJS.Signals) => void = (pid, signal) => {
    process.kill(pid, signal);
  }
): Promise<boolean> {
  const directPidPath = join(baseDir, "supervisor.pid");
  const nestedPidPath = join(
    baseDir,
    ".pairflow",
    "bubbles",
    bubbleId,
    "supervisor.pid"
  );
  let terminated = false;
  for (const pidPath of [nestedPidPath, directPidPath]) {
    try {
      const raw = await readFile(pidPath, "utf-8");
      const pid = parseInt(raw.trim(), 10);
      if (!Number.isNaN(pid) && pid > 0 && pid !== process.pid) {
        try {
          killFn(pid, "SIGTERM");
          terminated = true;
        } catch {
          // Process might already be dead
        }
      }
      await rm(pidPath, { force: true });
    } catch {
      // Next
    }
  }
  return terminated;
}
