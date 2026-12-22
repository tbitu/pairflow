import { logsCommandDependencyDefaults } from "../../../v11/defaults/logs/logsCommandDependencyDefaults.js";
import {
  runBubbleLogsCommand as runApplicationBubbleLogsCommand,
  type BubbleLogsCommandOptions
} from "../../../v11/application/logs/logsCliCommand.js";
import type { LogsCommandDependencies } from "../../../v11/application/logs/logsCommandContract.js";

export {
  getBubbleLogsHelpText,
  parseBubbleLogsCommandOptions,
  renderLogEntry
} from "../../../v11/application/logs/logsCliCommand.js";
export type {
  BubbleLogsCommandOptions,
  BubbleLogsHelpCommandOptions,
  ParsedBubbleLogsCommandOptions,
  LogsCommandDependencies
} from "../../../v11/application/logs/logsCliCommand.js";

export async function runBubbleLogsCommand(
  options: BubbleLogsCommandOptions,
  dependencies: Partial<LogsCommandDependencies> = {},
  onLine?: (line: string) => void
): Promise<number> {
  return runApplicationBubbleLogsCommand(
    options,
    {
      ...logsCommandDependencyDefaults,
      ...dependencies
    },
    onLine
  );
}
