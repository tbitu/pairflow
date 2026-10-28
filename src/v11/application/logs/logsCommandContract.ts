import type { BubbleLogPipelinePort } from "../../ports/bubbleLogging.js";

export interface LogsCommandDependencies {
  createLogPipeline: (bubbleId: string, options?: { logDir?: string }) => BubbleLogPipelinePort;
}
