import { join } from "node:path";

import { formatLogEntryMessage } from "../../../../shared/logging/bubbleLogFormatting.js";
import type { BubbleLogEntry } from "../../../../ports/bubbleLogging.js";
import type { LogsCommandDependencies } from "../../logsCommandContract.js";
import type { BubbleLogsCommandOptions } from "./logsCliOptions.js";

export function renderLogEntry(entry: BubbleLogEntry, raw: boolean): string {
  if (raw) {
    return JSON.stringify(entry);
  }
  return formatLogEntryMessage(entry);
}

export async function runBubbleLogsCommand(
  options: BubbleLogsCommandOptions,
  dependencies: LogsCommandDependencies,
  onLine?: (line: string) => void
): Promise<number> {
  const output = onLine ?? ((line: string) => process.stdout.write(`${line}\n`));
  let logDir = options.logDir;
  if (logDir === undefined && options.repo !== undefined) {
    logDir = join(options.repo, ".pairflow", "bubbles", options.id, "logs");
  }

  const pipeline = dependencies.createLogPipeline(options.id, {
    ...(logDir !== undefined ? { logDir } : {})
  });

  const initialEntries = await pipeline.readEntries({
    role: options.role,
    round: options.round,
    step: options.step,
    thoughts: options.thoughts,
    toolsOnly: options.toolsOnly,
    limit: options.limit
  });

  for (const entry of initialEntries) {
    output(renderLogEntry(entry, options.raw ?? false));
  }

  if (!options.follow) {
    return 0;
  }

  let seenCount = initialEntries.length;
  let isStopped = false;

  const onSigInt = (): void => {
    isStopped = true;
  };
  process.once("SIGINT", onSigInt);

  while (!isStopped) {
    await new Promise((r) => setTimeout(r, 500));
    if (isStopped) {
      break;
    }

    const currentEntries = await pipeline.readEntries({
      role: options.role,
      round: options.round,
      step: options.step,
      thoughts: options.thoughts,
      toolsOnly: options.toolsOnly
    });

    if (currentEntries.length > seenCount) {
      const newEntries = currentEntries.slice(seenCount);
      for (const entry of newEntries) {
        output(renderLogEntry(entry, options.raw ?? false));
      }
      seenCount = currentEntries.length;
    }
  }

  process.removeListener("SIGINT", onSigInt);
  await pipeline.close();
  return 0;
}
