import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseBubbleConfigToml } from "../../../config/bubbleConfig.js";
import { DshSdkChannel } from "../../infrastructure/channel/jsonrpc/dshSdkChannel.js";
import { BubbleLogPipeline } from "../../infrastructure/logging/bubbleLogPipeline.js";
import { BubbleSupervisor } from "../../application/supervisor/bubbleSupervisor.js";
import { resolveBubbleById } from "../../infrastructure/executor/workspace/bubbleLookup.js";
import { readStateSnapshot, writeStateSnapshot } from "../../infrastructure/state/stateStore.js";
import {
  appendProtocolEnvelope,
  readTranscriptEnvelopes
} from "../../infrastructure/artifact/transcript/transcriptStore.js";
import { emitBubbleNotification } from "../../infrastructure/channel/notifications.js";
import {
  buildDshCordisPatchYaml,
  resolveDshModelSelection
} from "../../shared/command/agentCommand.js";
import type { BubbleConfig } from "../../shared/config/bubbleConfigTypes.js";

export { resolveBubbleById };

export interface CreateBubbleSupervisorOptions {
  worktreePath: string;
  repoPath?: string | undefined;
  provider?: string | undefined;
  model?: string | undefined;
  patchFilePath?: string | undefined;
  bubbleConfig?: BubbleConfig | undefined;
}

export function createBubbleSupervisor(
  bubbleId: string,
  options: CreateBubbleSupervisorOptions
): BubbleSupervisor {
  const repoPath = options.repoPath ?? options.worktreePath;

  let bubbleConfig = options.bubbleConfig;
  if (!bubbleConfig) {
    try {
      const bubbleTomlPath = join(
        repoPath,
        ".pairflow",
        "bubbles",
        bubbleId,
        "bubble.toml"
      );
      if (existsSync(bubbleTomlPath)) {
        bubbleConfig = parseBubbleConfigToml(readFileSync(bubbleTomlPath, "utf8"));
      }
    } catch {
      // Ignored
    }
  }

  const agentsConfig = bubbleConfig?.agents;
  const agentModels: string[] = [];
  if (agentsConfig) {
    if (agentsConfig.implementer_model) agentModels.push(agentsConfig.implementer_model);
    if (agentsConfig.reviewer_model) agentModels.push(agentsConfig.reviewer_model);
    if (agentsConfig.meta_reviewer_model) agentModels.push(agentsConfig.meta_reviewer_model);
  }
  if (options.model) {
    agentModels.push(options.model);
  }

  let patchFilePath = options.patchFilePath;
  if (patchFilePath === undefined && agentModels.length > 0) {
    const hasLocal = agentModels.some((m) => resolveDshModelSelection(m).isLocal);
    if (hasLocal) {
      const bubbleDir = join(repoPath, ".pairflow", "bubbles", bubbleId);
      mkdirSync(bubbleDir, { recursive: true });
      patchFilePath = join(bubbleDir, "cordis.patch.yml");
      writeFileSync(patchFilePath, buildDshCordisPatchYaml(agentModels), "utf8");
    }
  }

  const logPipeline = new BubbleLogPipeline(bubbleId, {
    logDir: join(repoPath, ".pairflow", "bubbles", bubbleId, "logs")
  });
  const watchdogMinutes = bubbleConfig?.watchdog_timeout_minutes ?? 30;
  const channel = new DshSdkChannel({
    patchFilePath,
    defaultIdleTimeoutMs: watchdogMinutes * 60_000,
    onStderr: (data) => {
      void logPipeline.append({
        bubbleId,
        role: "supervisor",
        round: 0,
        kind: "error",
        message: `[dsh stderr] ${data}`
      }).catch(() => {});
    }
  });

  return new BubbleSupervisor(bubbleId, {
    channel,
    logPipeline,
    worktreePath: options.worktreePath,
    repoPath,
    provider: options.provider,
    model: options.model,
    patchFilePath,
    agentsConfig,
    bubbleConfig,
    readStateSnapshot,
    readTranscriptEnvelopes,
    writeStateSnapshot,
    appendProtocolEnvelope,
    emitNotification: emitBubbleNotification
  });
}
