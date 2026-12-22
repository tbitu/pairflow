import { parseArgs } from "node:util";

import {
  createBubbleSupervisor,
  resolveBubbleById
} from "../../../v11/defaults/supervisor/bubbleSupervisorDefaults.js";

export interface BubbleSupervisorCommandOptions {
  id: string;
  repo?: string | undefined;
  provider?: string | undefined;
  model?: string | undefined;
  patch?: string | undefined;
  help: false;
}

export interface BubbleSupervisorHelpCommandOptions {
  help: true;
}

export type ParsedBubbleSupervisorCommandOptions =
  | BubbleSupervisorCommandOptions
  | BubbleSupervisorHelpCommandOptions;

export function getBubbleSupervisorHelpText(): string {
  return [
    "Usage:",
    "  pairflow bubble supervisor --id <id> [--repo <path>] [--provider <provider>] [--model <model>] [--patch <path>]",
    "",
    "Options:",
    "  --id <id>             Bubble id",
    "  --repo <path>         Optional repository path",
    "  --provider <provider> Optional model provider (defaults to deepseek-official)",
    "  --model <model>       Optional model name (defaults to deepseek-flash)",
    "  --patch <path>        Optional Cordis patch YAML overlay",
    "  -h, --help            Show this help",
    "",
    "Notes:",
    "  Runs the headless supervisor daemon for a bubble, orchestrating turns, handoffs, and settlement."
  ].join("\n");
}

export function parseBubbleSupervisorCommandOptions(
  args: string[]
): ParsedBubbleSupervisorCommandOptions {
  const parsed = parseArgs({
    args,
    options: {
      id: { type: "string" },
      repo: { type: "string" },
      provider: { type: "string" },
      model: { type: "string" },
      patch: { type: "string" },
      help: { type: "boolean", short: "h" }
    },
    strict: true,
    allowPositionals: false
  });

  if (parsed.values.help ?? false) {
    return { help: true };
  }

  const id = parsed.values.id;
  if (id === undefined || id.trim().length === 0) {
    throw new Error("Missing required option: --id");
  }

  return {
    id: id.trim(),
    repo: parsed.values.repo,
    provider: parsed.values.provider,
    model: parsed.values.model,
    patch: parsed.values.patch,
    help: false
  };
}

export interface RunBubbleSupervisorDependencies {
  resolveBubbleById?: typeof resolveBubbleById;
  createBubbleSupervisor?: typeof createBubbleSupervisor;
}

export async function runBubbleSupervisorCommand(
  args: string[],
  cwd: string = process.cwd(),
  dependencies: RunBubbleSupervisorDependencies = {}
): Promise<number> {
  const parsed = parseBubbleSupervisorCommandOptions(args);
  if (parsed.help) {
    process.stdout.write(`${getBubbleSupervisorHelpText()}\n`);
    return 0;
  }

  const resolveBubble = dependencies.resolveBubbleById ?? resolveBubbleById;
  const createSupervisor = dependencies.createBubbleSupervisor ?? createBubbleSupervisor;

  const resolved = await resolveBubble({
    bubbleId: parsed.id,
    ...(parsed.repo !== undefined ? { repoPath: parsed.repo } : {}),
    cwd
  });

  const supervisor = createSupervisor(parsed.id, {
    worktreePath: resolved.bubblePaths.worktreePath,
    repoPath: resolved.repoPath,
    provider: parsed.provider,
    model: parsed.model,
    patchFilePath: parsed.patch,
    bubbleConfig: resolved.bubbleConfig
  });

  const cleanup = () => {
    void Promise.resolve(supervisor.stop()).catch(() => {
      // Ignored during shutdown
    });
  };

  process.once("SIGINT", cleanup);
  process.once("SIGTERM", cleanup);

  try {
    await supervisor.start();
    const outcome = await supervisor.runLoop();
    return outcome?.kind === "EMIT_SUCCESS" ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Bubble supervisor encountered an error: ${message}\n`);
    return 1;
  } finally {
    process.removeListener("SIGINT", cleanup);
    process.removeListener("SIGTERM", cleanup);
    try {
      await supervisor.stop();
    } catch {
      // Ignored during stop
    }
  }
}
