import {
  asRestartBubbleError,
  restartBubble,
  type RestartBubbleResult
} from "./restartCommandApi.js";
import {
  getBubbleRestartHelpText,
  parseBubbleRestartCommandOptions
} from "./internal/cli/restartCommandCliOptions.js";
import {
  isSupervisorRunning
} from "../supervisor/supervisorProcessUtils.js";

export {
  getBubbleRestartHelpText,
  parseBubbleRestartCommandOptions
};
export type {
  BubbleRestartCommandOptions,
  BubbleRestartHelpCommandOptions,
  ParsedBubbleRestartCommandOptions
} from "./internal/cli/restartCommandCliOptions.js";

export interface BubbleRestartCommandDependencies {
  restartBubble?: typeof restartBubble;
  isSupervisorRunning?: (baseDir: string, bubbleId: string) => Promise<boolean>;
  launchSupervisor?: (
    bubbleId: string,
    worktreePath: string,
    repoPath?: string
  ) => Promise<void>;
}

export async function runBubbleRestartCommand(
  args: string[],
  cwd: string = process.cwd(),
  dependencies: BubbleRestartCommandDependencies = {}
): Promise<RestartBubbleResult | null> {
  const options = parseBubbleRestartCommandOptions(args);
  if (options.help) {
    return null;
  }

  const runRestartBubble = dependencies.restartBubble ?? restartBubble;
  try {
    const result = await runRestartBubble({
      bubbleId: options.id,
      repoPath: options.repo,
      cwd
    });
    if (result && result.state.state === "RUNNING") {
      const repoPath = options.repo ?? cwd;
      const checkSupervisor =
        dependencies.isSupervisorRunning ?? isSupervisorRunning;
      const running = await checkSupervisor(repoPath, options.id);
      if (!running && dependencies.launchSupervisor !== undefined) {
        await dependencies.launchSupervisor(
          options.id,
          result.worktreePath,
          options.repo
        );
      }
    }
    return result;
  } catch (error) {
    asRestartBubbleError(error);
  }
}
