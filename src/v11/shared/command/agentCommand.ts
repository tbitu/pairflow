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

/**
 * Build the Cordis patch YAML overlay passed via `dsh --profile headless --patch <path>`.
 * Configures `agent-default-model` for either `deepseek-official` (`deepseek-flash`) or
 * `lmstudio` (via `llm-pi-ai` OpenAI-compatible local server at `http://127.0.0.1:1235/v1`),
 * and extends `bash-sandbox` timeout to 600s for build/test runs.
 */
export function buildDshCordisPatchYaml(model?: string): string {
  const selection = resolveDshModelSelection(model);
  const localModelId = selection.isLocal ? selection.model : "pairflow-local";
  return [
    "- id: agent-default-model",
    "  config:",
    `    provider: ${JSON.stringify(selection.provider)}`,
    `    model: ${JSON.stringify(selection.model)}`,
    "- id: llm-pi-ai",
    "  config:",
    "    providers:",
    "      lmstudio:",
    '        displayName: "LM Studio"',
    '        api: "openai-completions"',
    '        apiKeyEnv: "LMSTUDIO_API_KEY"',
    '        baseURL: "http://127.0.0.1:1235/v1"',
    "        timeoutMs: 3600000",
    "        streamIdleTimeoutMs: 1800000",
    "        models:",
    `          - id: ${JSON.stringify(localModelId)}`,
    `            name: ${JSON.stringify(localModelId)}`,
    "            contextWindow: 262144",
    "- id: bash-sandbox",
    "  config:",
    "    timeoutMs: 600000"
  ].join("\n");
}

const DSH_PANE_DRIVER_RENDER_LINES: readonly string[] = [
  'const { spawn } = process.getBuiltinModule("node:child_process");',
  'const fs = process.getBuiltinModule("node:fs");',
  'const path = process.getBuiltinModule("node:path");',
  'const os = process.getBuiltinModule("node:os");',
  "const args = process.argv.slice(2);",
  'const readFlag = (f, d) => { const i = args.indexOf(f); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };',
  'const role = readFlag("--role", "implementer");',
  'const modelLabel = readFlag("--model", "deepseek-official/deepseek-flash");',
  'const patchPath = readFlag("--patch", ".pairflow/dsh/patch-implementer.yml");',
  "const statePath = `.pairflow/dsh/state-${role}.json`;",
  "const inboxPath = `.pairflow/dsh/inbox-${role}.ndjson`;",
  'let startupPrompt = readFlag("--prompt", "");',
  'let sessionId, inputBuffer = "", activeChild = null, escapeArmedAt = 0, busyLine = "", footerVisible = false;',
  "const writeRuntimeState = (status, extra = {}) => {",
  '  try { fs.writeFileSync(statePath, JSON.stringify({ agent: "dsh", role, model: modelLabel, pid: process.pid, childPid: activeChild?.pid ?? null, status, sessionId: sessionId ?? null, updatedAt: new Date().toISOString(), ...extra })); } catch {}',
  "};",
  "const resolveApiKey = () => {",
  '  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY;',
  '  for (const d of [".dsh", ".reasonix"]) {',
  '    try { const f = path.join(os.homedir(), d, ".env"); if (fs.existsSync(f)) { const m = fs.readFileSync(f, "utf8").match(/^DEEPSEEK_API_KEY=(.+)$/m); if (m) return m[1].trim(); } } catch {}',
  '  }',
  '  return "";',
  '};',
  'const apiKey = resolveApiKey();',
  "const printHeader = () => {",
  '  process.stdout.write(`┃ dsh (${role} · ${modelLabel}) · ask anything\\n▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\\n`);',
  "};",
  "const clearFooter = () => {",
  "  if (!footerVisible) return;",
  '  process.stdout.write(busyLine ? "\\r\\x1b[2K\\x1b[1A\\r\\x1b[2K" : "\\r\\x1b[2K");',
  "  footerVisible = false;",
  "};",
  "const renderFooter = () => {",
  "  clearFooter();",
  "  const cols = Math.max(20, (process.stdout.columns || 80) - 8);",
  '  const display = inputBuffer.length > cols ? "..." + inputBuffer.slice(-(cols - 3)) : inputBuffer;',
  '  process.stdout.write(`┃ > ${display}` + (busyLine ? `\\n${busyLine}` : ""));',
  "  footerVisible = true;",
  "};",
  "const clearBusy = () => { busyLine = \"\"; renderFooter(); };",
  "const drawBusy = (text) => { busyLine = text; renderFooter(); };",
  "const logAboveBusy = (line) => {",
  "  clearFooter();",
  "  process.stdout.write(`${line}\\n`);",
  "  renderFooter();",
  "};",
  "const renderIdlePrompt = () => {",
  '  busyLine = "";',
  '  writeRuntimeState("idle");',
  "  renderFooter();",
  "};",
  "const redrawInputLine = () => { renderFooter(); };",
  "const summarizeEvent = (ev) => {",
  '  if (ev.type === "session" && ev.sessionId) {',
  "    sessionId = ev.sessionId;",
  '    writeRuntimeState("busy", { sessionId });',
  "    return;",
  "  }",
  '  if (ev.type === "status" && ev.phase === "step_start") {',
  '    const step = ev.step ?? ev.stepIndex ?? 1;',
  '    writeRuntimeState("busy", { stepIndex: step });',
  "    drawBusy(`  ⣾ working (step ${step}) · dsh (${modelLabel}) · esc interrupt`);",
  "    return;",
  "  }",
  '  if (ev.type === "thinking" && ev.text) {',
  '    const text = String(ev.text).trim();',
  '    if (text) { for (const l of text.split("\\n")) logAboveBusy(`  \\x1b[90m💭 ${l}\\x1b[0m`); }',
  "    return;",
  "  }",
  '  if (ev.type === "tool_call") {',
  '    writeRuntimeState("busy", { lastTool: ev.tool });',
  "    const inp = ev.input ?? {};",
  '    const detail = ev.tool === "bash" && inp.command ? inp.command : inp.file_path ? inp.file_path : JSON.stringify(inp);',
  '    logAboveBusy(`  \\x1b[33m🔧 ${ev.tool}:\\x1b[0m ${detail}`);',
  "    return;",
  "  }",
  '  if (ev.type === "tool_result") {',
  '    const icon = ev.status === "error" ? "\\x1b[31m✗\\x1b[0m" : "\\x1b[32m✓\\x1b[0m";',
  '    const raw = String(ev.result ?? "").trim();',
  '    if (!raw) { logAboveBusy(`  ${icon} ${ev.status}`); return; }',
  '    const lines = raw.split("\\n");',
  '    for (const l of lines.slice(0, 15)) logAboveBusy(`  ${icon} ${l}`);',
  '    if (lines.length > 15) logAboveBusy(`  \\x1b[90m... (${lines.length - 15} more lines)\\x1b[0m`);',
  "    return;",
  "  }",
  '  if (ev.type === "text" && ev.text) {',
  "    logAboveBusy(String(ev.text).trimEnd());",
  "    return;",
  "  }",
  '  if (ev.type === "error" && ev.message) {',
  "    logAboveBusy(`  ✗ Error: ${ev.message}`);",
  "  }",
  "};"
];

const DSH_PANE_DRIVER_LOOP_LINES: readonly string[] = [
  "const invokeDshOnce = (promptText, resumeId) => new Promise((resolveRun) => {",
  '  const cliArgs = ["--profile", "headless", "--patch", patchPath, "--json"];',
  '  if (resumeId) { cliArgs.push("--session-id", resumeId); }',
  "  cliArgs.push(promptText);",
  '  const child = spawn("dsh", cliArgs, {',
  '    stdio: ["ignore", "pipe", "pipe"],',
  "    env: {",
  "      ...process.env,",
  '      DSH_PERMISSION_MODE: "danger-full-access",',
  '      DSH_TELEMETRY_DISABLED: "1",',
  '      LMSTUDIO_API_KEY: process.env.LMSTUDIO_API_KEY || "lm-studio",',
  '      ...(apiKey ? { DEEPSEEK_API_KEY: apiKey } : {})',
  "    }",
  "  });",
  "  activeChild = child;",
  '  writeRuntimeState("busy");',
  '  let stdoutBuf = "";',
  '  let stderrBuf = "";',
  '  child.stdout.setEncoding("utf8");',
  '  child.stderr.setEncoding("utf8");',
  '  child.stdout.on("data", (chunk) => {',
  "    stdoutBuf += chunk;",
  '    const lines = stdoutBuf.split("\\n");',
  '    stdoutBuf = lines.pop() ?? "";',
  "    for (const line of lines) {",
  "      if (!line.trim()) continue;",
  "      try { summarizeEvent(JSON.parse(line)); } catch {}",
  "    }",
  "  });",
  '  child.stderr.on("data", (chunk) => { stderrBuf += chunk; });',
  '  child.on("close", (code) => {',
  "    activeChild = null;",
  "    resolveRun({ code: code ?? 1, stderr: stderrBuf });",
  "  });",
  "});",
  "const runTurn = async (rawPrompt) => {",
  "  const promptText = rawPrompt.trim();",
  "  if (!promptText) { renderIdlePrompt(); return; }",
  '  if (promptText === "/new" || promptText === "/clear") {',
  "    sessionId = undefined;",
  '    logAboveBusy("● Session cleared.");',
  "    printHeader();",
  "    renderIdlePrompt();",
  "    return;",
  "  }",
  "  escapeArmedAt = 0;",
  "  busyLine = `  ⣾ working · dsh (${modelLabel}) · esc interrupt`;",
  "  logAboveBusy(`● User: ${promptText}`);",
  "  let res = await invokeDshOnce(promptText, sessionId);",
  '  if (res.code !== 0 && sessionId && res.stderr.includes("does not exist")) {',
  "    sessionId = undefined;",
  "    res = await invokeDshOnce(promptText, undefined);",
  "  }",
  "  if (res.code !== 0) {",
  '    const err = res.stderr.trim().split("\\n")[0] || `exit ${res.code}`;',
  '    logAboveBusy(`  \\x1b[31m✗ dsh error: ${err}\\x1b[0m`);',
  "  }",
  "  renderIdlePrompt();",
  "};",
  "let turnQueue = Promise.resolve();",
  "const enqueueTurn = (text) => {",
  "  turnQueue = turnQueue.then(() => runTurn(text)).catch(() => renderIdlePrompt());",
  "};",
  "const handleSubmittedLine = (rawLine) => {",
  "  const trimmed = rawLine.trim();",
  "  if (!trimmed) return;",
  '  if (trimmed.startsWith("{")) {',
  "    try {",
  "      const msg = JSON.parse(trimmed);",
  '      if (msg && msg.type === "pairflow_control") {',
  '        if (msg.action === "new_session") { sessionId = undefined; writeRuntimeState("idle"); return; }',
  '        if (msg.action === "interrupt" && activeChild) { activeChild.kill("SIGINT"); return; }',
  "      }",
  '      if (msg && msg.type === "pairflow_turn" && typeof msg.prompt === "string") {',
  "        if (msg.resetSession) { sessionId = undefined; }",
  "        enqueueTurn(msg.prompt);",
  "        return;",
  "      }",
  "    } catch {}",
  "  }",
  "  enqueueTurn(trimmed);",
  "};",
  "setInterval(() => {",
  "  try {",
  "    if (!fs.existsSync(inboxPath)) return;",
  '    const raw = fs.readFileSync(inboxPath, "utf8");',
  "    if (!raw.trim()) return;",
  '    fs.writeFileSync(inboxPath, "");',
  '    for (const line of raw.split("\\n")) { handleSubmittedLine(line); }',
  "  } catch {}",
  "}, 150).unref();",
  "if (process.stdin.isTTY) { process.stdin.setRawMode(true); }",
  "process.stdin.resume();",
  'process.stdin.setEncoding("utf8");',
  'process.stdin.on("data", (chunk) => {',
  "  if (activeChild) {",
  '    if (chunk.includes("\\x1b")) {',
  "      const now = Date.now();",
  "      if (escapeArmedAt > 0 && now - escapeArmedAt < 5000) {",
  '        activeChild.kill("SIGINT");',
  "        escapeArmedAt = 0;",
  "      } else {",
  "        escapeArmedAt = now;",
  "        drawBusy(`  ⣾ working · dsh (${modelLabel}) · esc again to interrupt`);",
  "      }",
  "    }",
  "    return;",
  "  }",
  "  let needRedraw = false;",
  "  for (let i = 0; i < chunk.length; i += 1) {",
  "    const ch = chunk[i];",
  '    if (ch === "\\x03") { process.exit(0); }',
  '    if (ch === "\\x15") { inputBuffer = ""; needRedraw = true; continue; }',
  '    if (ch === "\\x7f" || ch === "\\b") {',
  "      inputBuffer = inputBuffer.slice(0, -1);",
  "      needRedraw = true;",
  "      continue;",
  "    }",
  '    if (ch === "\\r" || (ch === "\\n" && i === chunk.length - 1)) {',
  "      const submitted = inputBuffer;",
  '      inputBuffer = "";',
  "      redrawInputLine();",
  "      needRedraw = false;",
  "      handleSubmittedLine(submitted);",
  "      continue;",
  "    }",
  '    if (ch === "\\n" || ch === "\\t") { inputBuffer += " "; needRedraw = true; continue; }',
  '    if (ch >= " ") { inputBuffer += ch; needRedraw = true; }',
  "  }",
  "  if (needRedraw) { redrawInputLine(); }",
  "});",
  "printHeader();",
  "if (startupPrompt.trim().length > 0) {",
  "  const initial = startupPrompt;",
  '  startupPrompt = "";',
  "  enqueueTurn(initial);",
  "} else {",
  "  renderIdlePrompt();",
  "}"
];

export function buildDshPaneDriverSource(): string {
  return [...DSH_PANE_DRIVER_RENDER_LINES, ...DSH_PANE_DRIVER_LOOP_LINES].join("\n");
}

function buildDshLaunchArgs(input: {
  agentName: AgentName;
  roleName: AgentRole | undefined;
  model: string | undefined;
  startupPrompt: string | undefined;
}): string[] {
  const profile = getAgentRuntimeProfile(input.agentName);
  const roleName = input.roleName ?? "implementer";
  const selection = resolveDshModelSelection(input.model);
  const args: string[] = [
    ".pairflow/dsh/pane-driver.mjs",
    "--role",
    roleName,
    "--model",
    selection.label,
    "--patch",
    `.pairflow/dsh/patch-${roleName}.yml`
  ];
  const hasStartupPrompt = (input.startupPrompt?.trim().length ?? 0) > 0;
  if (profile.startupPromptDelivery === "cli_arg" && hasStartupPrompt) {
    args.push("--prompt", input.startupPrompt as string);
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
  const driverSource = buildDshPaneDriverSource();
  return [
    'export DSH_PERMISSION_MODE="danger-full-access"',
    'export DSH_TELEMETRY_DISABLED="1"',
    'export LMSTUDIO_API_KEY="${LMSTUDIO_API_KEY:-lm-studio}"',
    "mkdir -p .pairflow/dsh",
    `printf '%s\\n' ${shellQuote(patchYaml)} > ${shellQuote(patchPath)}`,
    `printf '%s\\n' ${shellQuote(driverSource)} > .pairflow/dsh/pane-driver.mjs`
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
    `  ${renderLaunchCommand("node", launchArgs)}`,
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
