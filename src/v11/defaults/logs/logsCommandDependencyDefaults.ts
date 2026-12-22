import { BubbleLogPipeline } from "../../infrastructure/logging/bubbleLogPipeline.js";
import type { LogsCommandDependencies } from "../../application/logs/logsCommandContract.js";

export type { LogsCommandDependencies };

export const logsCommandDependencyDefaults: LogsCommandDependencies = {
  createLogPipeline: (bubbleId: string, options?: { logDir?: string }) =>
    new BubbleLogPipeline(bubbleId, options)
};
