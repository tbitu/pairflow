import type { ProcessSpawnPort } from "../../ports/processSpawn.js";
import { processSpawnDefault } from "../process/processSpawnDefaults.js";

export function defaultLaunchSupervisor(
  bubbleId: string,
  worktreePath: string,
  repoPath?: string,
  spawnFn: ProcessSpawnPort = processSpawnDefault
): Promise<void> {
  if (process.env.NODE_ENV === "test" || process.env.VITEST !== undefined) {
    return Promise.resolve();
  }
  const cliEntrypoint = process.argv[1] ?? "pairflow";
  const args = [cliEntrypoint, "bubble", "supervisor", "--id", bubbleId];
  if (repoPath !== undefined && repoPath.length > 0) {
    args.push("--repo", repoPath);
  }
  const child = spawnFn(
    process.execPath,
    args,
    {
      cwd: worktreePath,
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        DSH_PERMISSION_MODE: "danger-full-access"
      }
    }
  );
  if (child && typeof child.unref === "function") {
    child.unref();
  }
  return Promise.resolve();
}
