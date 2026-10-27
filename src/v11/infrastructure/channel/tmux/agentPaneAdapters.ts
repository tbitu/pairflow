import type { AgentName } from "../../../../contracts/kernel/agentIdentity.js";
import type {
  AgentPaneAdapter,
  AgentPaneReadinessOptions
} from "../../../shared/agent/agentPaneAdapter.js";
import {
  getAgentRuntimeProfile,
  isAgentNameRegistered,
  resolveStartupPasteSettleMs,
  resolveTmuxPasteOptions
} from "../../../shared/agent/agentRuntimeProfiles.js";
import type { TmuxRunner } from "../../../ports/tmuxSessions.js";
import type { SendAndSubmitTmuxPaneMessageOptions } from "../../../ports/tmuxDelivery.js";
import { waitForOpencodePaneReady } from "./tmuxOpencodeReadiness.js";
import { sendAndSubmitTmuxPaneMessage, sendTmuxPaneKeys } from "./tmuxPaneWrite.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Generic agent prompt line (`>` / `❯` / `›`), with optional pane-border glyph prefix. */
const PROMPT_LINE_PATTERN = /^\s*(?:[|│┃]\s*)*[>❯›]/u;
/** dsh bottom-bar boundary of the input box. */
const DSH_BOTTOM_BAR_PATTERN = /▀▀▀▀/u;
/** dsh input-box side boundary. */
const DSH_INPUT_BOX_PATTERN = /^\s*┃/u;

function findLastIndex(
  lines: readonly string[],
  predicate: (line: string) => boolean
): number {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (predicate(lines[i]!)) {
      return i;
    }
  }
  return -1;
}

function isPromptLine(line: string): boolean {
  return PROMPT_LINE_PATTERN.test(line);
}

/** Shared prompt-index derivation (generic prompt first, then bottom-bar fallback). */
function findDshPromptIndex(lines: readonly string[]): number {
  const promptIndex = findLastIndex(lines, isPromptLine);
  if (promptIndex >= 0) {
    return promptIndex;
  }
  const bottomBarIndex = findLastIndex(lines, (line) =>
    DSH_BOTTOM_BAR_PATTERN.test(line)
  );
  if (bottomBarIndex > 0) {
    let topOfInputIndex = bottomBarIndex - 1;
    while (
      topOfInputIndex >= 0
      && DSH_INPUT_BOX_PATTERN.test(lines[topOfInputIndex]!)
    ) {
      topOfInputIndex -= 1;
    }
    return topOfInputIndex + 1;
  }
  return -1;
}

function resolvePasteOptions(agentName: AgentName): SendAndSubmitTmuxPaneMessageOptions {
  return { maxChunkLength: 1024, ...resolveTmuxPasteOptions(agentName) };
}

/**
 * Accept any first-run folder-trust / bypass-permissions prompts if present.
 */
async function acceptDshTrustPrompt(
  runner: TmuxRunner,
  targetPane: string
): Promise<boolean> {
  let accepted = false;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const capture = await runner(["capture-pane", "-pt", targetPane], {
      allowFailure: true
    });
    if (capture.exitCode !== 0) {
      return accepted;
    }

    const normalized = capture.stdout.toLowerCase();
    if (
      normalized.includes("ask anything")
      || normalized.includes("tab agents")
      || normalized.includes("ctrl+p commands")
    ) {
      return accepted;
    }

    const looksLikeFolderTrustPrompt =
      normalized.includes("security guide")
      && normalized.includes("trust this folder");
    const looksLikeBypassPermissionsPrompt =
      normalized.includes("bypass permissions mode")
      && normalized.includes("accept");
    const looksLikeTrustPrompt =
      normalized.includes("do you trust the contents of this directory");

    if (looksLikeFolderTrustPrompt || looksLikeBypassPermissionsPrompt) {
      await sendAndSubmitTmuxPaneMessage(runner, targetPane, "Enter");
      accepted = true;
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }

    if (looksLikeTrustPrompt) {
      await sendAndSubmitTmuxPaneMessage(runner, targetPane, "1");
      accepted = true;
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }

    return accepted;
  }

  return accepted;
}

const dshPaneAdapter: AgentPaneAdapter = {
  name: "dsh",
  waitForReady(runner, targetPane, options?: AgentPaneReadinessOptions) {
    return waitForOpencodePaneReady({
      runner,
      targetPane,
      ...(options?.attempts !== undefined ? { attempts: options.attempts } : {}),
      ...(options?.retryDelayMs !== undefined
        ? { retryDelayMs: options.retryDelayMs }
        : {}),
      ...(options?.sleepForDelayMs !== undefined
        ? { sleepForDelayMs: options.sleepForDelayMs }
        : {}),
      ...(options?.settleDelayMs !== undefined
        ? { settleDelayMs: options.settleDelayMs }
        : {})
    });
  },
  async clearSession(runner, targetPane, options?: AgentPaneReadinessOptions) {
    const sleepForDelayMs = options?.sleepForDelayMs ?? sleep;
    await sendTmuxPaneKeys(runner, targetPane, "C-u");
    await sleepForDelayMs(process.env.VITEST ? 0 : 50);
    await sendTmuxPaneKeys(runner, targetPane, "/new");
    await sleepForDelayMs(process.env.VITEST ? 0 : 100);
    await sendTmuxPaneKeys(runner, targetPane, "Enter");
    await sleepForDelayMs(process.env.VITEST ? 0 : 200);
    return waitForOpencodePaneReady({
      runner,
      targetPane,
      attempts: options?.attempts ?? 15,
      retryDelayMs: options?.retryDelayMs ?? 200,
      sleepForDelayMs
    });
  },
  findLastPromptIndex(lines) {
    return findDshPromptIndex(lines);
  },
  hasVisiblePrompt(output) {
    const lines = output.split("\n");
    const hasChrome =
      lines.some((line) => DSH_BOTTOM_BAR_PATTERN.test(line))
      || /ask anything/iu.test(output)
      || /tab agents/iu.test(output)
      || /ctrl\+p commands/iu.test(output)
      || lines.some((line) => DSH_INPUT_BOX_PATTERN.test(line));
    if (hasChrome) {
      return true;
    }
    return lines.some(isPromptLine);
  },
  acceptTrustPrompt(runner, targetPane) {
    return acceptDshTrustPrompt(runner, targetPane);
  },
  isBusy(paneOutput) {
    return getAgentRuntimeProfile("dsh").paneBusyPatterns.some((pattern) =>
      pattern.test(paneOutput)
    );
  },
  resolvePasteOptions() {
    return resolvePasteOptions("dsh");
  },
  supportsConcurrentPanes: true,
  startupPromptDelivery: "cli_arg",
  trustPromptHandling: "dsh",
  postEmitInterruption: "dsh_double_escape",
  startupPasteSettleMs: resolveStartupPasteSettleMs("dsh"),
  minimalPastedGuidance: true,
  planWatchBackend: "dsh"
};

/** Concrete adapter for a registered agent name. */
export function getAgentPaneAdapter(agentName: AgentName): AgentPaneAdapter {
  getAgentRuntimeProfile(agentName);
  return dshPaneAdapter;
}

/**
 * Resolve the pane adapter for a possibly-undefined agent name.
 */
export function resolveAgentPaneAdapter(
  agentName: AgentName | undefined
): AgentPaneAdapter {
  if (agentName !== undefined && isAgentNameRegistered(agentName)) {
    return getAgentPaneAdapter(agentName);
  }
  return dshPaneAdapter;
}
