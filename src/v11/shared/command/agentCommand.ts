import { spawnSync } from "node:child_process";

import type { AgentName, AgentRole } from "../../../contracts/kernel/agentIdentity.js";
import type {
  PairflowCommandProfile,
  RoleMcpPolicy
} from "../config/bubbleConfigVocabulary.js";
import { getAgentRuntimeProfile } from "../agent/agentRuntimeProfiles.js";
import { shellQuote } from "../foundation/shellQuote.js";
import {
  buildPairflowCommandBootstrap,
  type PairflowRemoteWorkspaceAuthority
} from "./pairflowCommandBootstrap.js";
import { trimAndStripTrailingSlashes } from "../normalization/stringNormalization.js";

export interface BuildAgentCommandInput {
  agentName: AgentName;
  roleName?: AgentRole;
  roleMcpPolicy?: RoleMcpPolicy;
  model?: string;
  bubbleId: string;
  workspacePath?: string;
  worktreePath?: string;
  pairflowCommandProfile?: PairflowCommandProfile;
  externalPairflowCommand?: string;
  remoteWorkspaceAuthority?: PairflowRemoteWorkspaceAuthority;
  round?: number;
  repoPath?: string;
  taskArtifactPath?: string;
  startupPrompt?: string | undefined;
}

export interface DshModelSelection {
  provider: string;
  model: string;
  isLocal: boolean;
  label: string;
}

/**
 * Resolve a Pairflow model string into a DeepSeek Harness (`dsh`) provider + model
 * selection. Supports both cloud DeepSeek (`deepseek-flash`, `deepseek/deepseek-flash`,
 * `deepseek-official/deepseek-flash`) and local LM Studio models (`lmstudio/<id>`,
 * `local/<id>`).
 */
export function resolveDshModelSelection(model?: string): DshModelSelection {
  const cleaned =
    model !== undefined ? trimAndStripTrailingSlashes(model.trim()) : "";
  if (cleaned.length === 0) {
    return {
      provider: "deepseek-official",
      model: "deepseek-flash",
      isLocal: false,
      label: "deepseek-official/deepseek-flash"
    };
  }
  if (cleaned.startsWith("lmstudio/") || cleaned.startsWith("local/")) {
    const rawId = cleaned.slice(cleaned.indexOf("/") + 1).trim();
    const modelId = rawId.length > 0 ? rawId : "pairflow-implementer";
    return {
      provider: "lmstudio",
      model: modelId,
      isLocal: true,
      label: `lmstudio/${modelId}`
    };
  }
  if (
    cleaned.startsWith("deepseek/")
    || cleaned.startsWith("deepseek-official/")
  ) {
    const rawId = cleaned.slice(cleaned.indexOf("/") + 1).trim();
    const modelId = rawId.length > 0 ? rawId : "deepseek-flash";
    return {
      provider: "deepseek-official",
      model: modelId,
      isLocal: false,
      label: `deepseek-official/${modelId}`
    };
  }
  if (cleaned.includes("/")) {
    const slashIndex = cleaned.indexOf("/");
    const provider = cleaned.slice(0, slashIndex);
    const modelId = cleaned.slice(slashIndex + 1);
    return {
      provider,
      model: modelId,
      isLocal: false,
      label: `${provider}/${modelId}`
    };
  }
  return {
    provider: "deepseek-official",
    model: cleaned,
    isLocal: false,
    label: `deepseek-official/${cleaned}`
  };
}

interface LocalModelInfoItem {
  meta?: { n_ctx?: number };
  context_length?: number;
  context_window?: number;
}

interface LocalModelsResponse {
  data?: LocalModelInfoItem[];
  models?: LocalModelInfoItem[];
}

function resolveLocalContextWindow(
  explicit?: number,
  baseUrl?: string
): number {
  if (explicit !== undefined && Number.isInteger(explicit) && explicit > 0) {
    return explicit;
  }
  const envVal =
    process.env.PAIRFLOW_LOCAL_CONTEXT_WINDOW ??
    process.env.LOCAL_LLM_CONTEXT_WINDOW;
  if (envVal !== undefined) {
    const parsed = parseInt(envVal.trim(), 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  if (baseUrl) {
    try {
      const cleanUrl = baseUrl.replace(/\/+$/, "");
      const res = spawnSync("curl", ["-s", "--max-time", "1", `${cleanUrl}/models`], {
        encoding: "utf8"
      });
      if (res.status === 0 && res.stdout) {
        const json = JSON.parse(res.stdout) as LocalModelsResponse;
        const list = Array.isArray(json.data)
          ? json.data
          : Array.isArray(json.models)
            ? json.models
            : [];
        for (const item of list) {
          const nCtx =
            item.meta?.n_ctx ??
            item.context_length ??
            item.context_window;
          if (typeof nCtx === "number" && nCtx > 0) {
            return nCtx;
          }
        }
      }
    } catch {
      // Ignored
    }
  }
  return 196608;
}

export interface DshCordisPatchOptions {
  contextWindow?: number | undefined;
  baseUrl?: string | undefined;
}

/**
 * Build the Cordis patch YAML overlay passed via `dsh --profile headless --patch <path>`.
 * Configures `agent-default-model` for either `deepseek-official` (`deepseek-flash`) or
 * `lmstudio` (via `llm-pi-ai` OpenAI-compatible local server at `http://127.0.0.1:1235/v1`),
 * and extends `bash-sandbox` timeout to 600s for build/test runs.
 */
export function buildDshCordisPatchYaml(
  models?: string | readonly string[],
  options?: DshCordisPatchOptions
): string {
  const modelList: string[] =
    typeof models === "string"
      ? models.trim().length > 0
        ? [models]
        : []
      : models !== undefined
        ? models.filter((m): m is string => typeof m === "string")
        : [];
  const localModelIds = new Set<string>();
  let primarySelection: DshModelSelection | undefined;
  for (const m of modelList) {
    const sel = resolveDshModelSelection(m);
    if (!primarySelection) {
      primarySelection = sel;
    }
    if (sel.isLocal) {
      localModelIds.add(sel.model);
    }
  }
  if (!primarySelection) {
    primarySelection = resolveDshModelSelection(
      typeof models === "string" ? models : undefined
    );
  }
  if (localModelIds.size === 0) {
    localModelIds.add("pairflow-local");
  } else {
    localModelIds.add("pairflow-implementer");
    localModelIds.add("pairflow-reviewer");
    localModelIds.add("pairflow-meta-reviewer");
  }
  const lmStudioBaseUrl =
    options?.baseUrl ??
    process.env.LMSTUDIO_BASE_URL ??
    "http://127.0.0.1:1235/v1";

  const contextWindow = resolveLocalContextWindow(
    options?.contextWindow,
    lmStudioBaseUrl
  );

  return [
    "- id: agent-default-model",
    "  config:",
    `    provider: ${JSON.stringify(primarySelection.provider)}`,
    `    model: ${JSON.stringify(primarySelection.model)}`,
    "- id: llm-pi-ai",
    "  config:",
    "    providers:",
    "      lmstudio:",
    '        displayName: "LM Studio"',
    '        api: "openai-completions"',
    '        apiKeyEnv: "LMSTUDIO_API_KEY"',
    `        baseURL: ${JSON.stringify(lmStudioBaseUrl)}`,
    "        timeoutMs: 3600000",
    "        streamIdleTimeoutMs: 1800000",
    "        models:",
    ...Array.from(localModelIds).flatMap((id) => [
      `          - id: ${JSON.stringify(id)}`,
      `            name: ${JSON.stringify(id)}`,
      `            contextWindow: ${contextWindow}`
    ]),
    "- id: compaction-basic",
    "  config:",
    "    auto: true",
    "    thresholdRatio: 0.85",
    "    headroomTokens: 4096",
    "    retainRatio: 0.16",
    "    modelPolicies:",
    ...Array.from(localModelIds).flatMap((id) => [
      '      - provider: "lmstudio"',
      `        model: ${JSON.stringify(id)}`,
      "        thresholdRatio: 0.85",
      "        headroomTokens: 4096",
      "        retainRatio: 0.16"
    ]),
    "- id: bash-sandbox",
    "  config:",
    "    timeoutMs: 600000"
  ].join("\n");
}

function buildDshLaunchArgs(input: {
  agentName: AgentName;
  roleName: AgentRole | undefined;
  model: string | undefined;
  startupPrompt: string | undefined;
}): string[] {
  const profile = getAgentRuntimeProfile(input.agentName);
  const roleName = input.roleName ?? "implementer";
  const args: string[] = [
    "--profile",
    "headless",
    "--patch",
    `.pairflow/dsh/patch-${roleName}.yml`
  ];
  const hasStartupPrompt = (input.startupPrompt?.trim().length ?? 0) > 0;
  if (profile.startupPromptDelivery === "cli_arg" && hasStartupPrompt) {
    args.push(input.startupPrompt as string);
  }
  return args;
}

function buildDshPreparation(input: {
  roleName: AgentRole | undefined;
  model: string | undefined;
}): string[] {
  const roleName = input.roleName ?? "implementer";
  const patchPath = `.pairflow/dsh/patch-${roleName}.yml`;
  const patchYaml = buildDshCordisPatchYaml(input.model);
  return [
    'export DSH_PERMISSION_MODE="danger-full-access"',
    'export DSH_TELEMETRY_DISABLED="1"',
    'export LMSTUDIO_API_KEY="${LMSTUDIO_API_KEY:-lm-studio}"',
    "mkdir -p .pairflow/dsh",
    `printf '%s\\n' ${shellQuote(patchYaml)} > ${shellQuote(patchPath)}`
  ];
}

function buildMissingBinaryMessage(agentName: AgentName, bubbleId: string): string {
  return `${agentName} CLI not found in PATH for bubble ${bubbleId}. Install @deepseek-ai/dsh (npm i -g @deepseek-ai/dsh).`;
}

/**
 * Build the shell script that launches DeepSeek Harness (`dsh`) in a bubble pane.
 */
export function buildAgentCommand(input: BuildAgentCommandInput): string {
  const agentName = input.agentName;
  const bubbleId = input.bubbleId;
  const workspacePath = (input.workspacePath ?? input.worktreePath ?? "").trim();
  if (workspacePath.length === 0) {
    throw new Error(
      `AGENT_COMMAND_WORKSPACE_REQUIRED: Workspace path is required to build agent command for bubble ${bubbleId}.`
    );
  }
  const missingBinaryMessage = buildMissingBinaryMessage(agentName, bubbleId);
  const worktreePinningMessage = `Failed to pin agent root to workspace ${workspacePath} for bubble ${bubbleId}.`;

  const launchArgs = buildDshLaunchArgs({
    agentName,
    roleName: input.roleName,
    model: input.model,
    startupPrompt: input.startupPrompt
  });
  const pairflowBootstrap = buildPairflowCommandBootstrap(
    workspacePath,
    input.pairflowCommandProfile ?? "external",
    input.externalPairflowCommand,
    input.remoteWorkspaceAuthority
  );

  const agentLaunchBlock = buildAgentLaunchBlock({
    agentName,
    bubbleId,
    launchArgs,
    profilePreparation: buildDshPreparation({
      roleName: input.roleName,
      model: input.model
    }),
    missingBinaryMessage
  });

  const script = [
    "set +e",
    `if ! cd ${shellQuote(workspacePath)}; then`,
    `  printf '%s\\n' ${shellQuote(worktreePinningMessage)}`,
    "  exec bash -i",
    "fi",
    ...pairflowBootstrap,
    ...agentLaunchBlock
  ].join("\n");
  return `bash -lc ${shellQuote(script)}`;
}

function buildAgentLaunchBlock(input: {
  agentName: AgentName;
  bubbleId: string;
  launchArgs: string[];
  profilePreparation: string[];
  missingBinaryMessage: string;
}): string[] {
  const { agentName, bubbleId, launchArgs, profilePreparation, missingBinaryMessage } = input;
  const droppedShellLine = `printf '${agentName} exited (code %s). Dropping to interactive shell.\\n' "$agent_exit_code"`;

  return [
    `if command -v ${agentName} >/dev/null 2>&1; then`,
    ...profilePreparation,
    `  ${renderLaunchCommand(agentName, launchArgs)}`,
    "  agent_exit_code=$?",
    `  ${droppedShellLine}`,
    "  exec bash -i",
    "fi",
    `printf '%s\\n' ${shellQuote(missingBinaryMessage)}`,
    `printf 'bubble=${bubbleId}\\n'`,
    "exec bash -i"
  ];
}

function renderLaunchCommand(executable: string, args: string[]): string {
  return [executable, ...args].map(shellQuote).join(" ");
}
