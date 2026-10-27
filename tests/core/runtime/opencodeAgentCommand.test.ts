import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  buildAgentCommand,
  buildDshCordisPatchYaml,
  buildDshPaneDriverSource,
  resolveDshModelSelection
} from "../../../src/v11/shared/command/agentCommand.js";

describe("buildDshPaneDriverSource", () => {
  it("generates a self-contained pane driver script with bottom-anchored prompt frame and JSON mechanisms", () => {
    const src = buildDshPaneDriverSource();
    expect(src).toContain('spawn("dsh", cliArgs');
    expect(src).toContain("--profile");
    expect(src).toContain("headless");
    expect(src).toContain("--json");
    expect(src).toContain("writeRuntimeState");
    expect(src).toContain("statePath");
    expect(src).toContain("inboxPath");
    expect(src).toContain("renderFooter");
    expect(src).toContain("clearFooter");
    expect(src).toContain("pairflow_turn");
    expect(src).toContain("pairflow_control");
    expect(src).toContain("esc again to interrupt");
  });

  it("produces syntactically valid JavaScript", () => {
    const src = buildDshPaneDriverSource();
    expect(() => new vm.Script(src)).not.toThrow();
  });
});

describe("resolveDshModelSelection", () => {
  it("resolves deepseek-flash and empty models to deepseek-official/deepseek-flash", () => {
    expect(resolveDshModelSelection(undefined)).toEqual({
      provider: "deepseek-official",
      model: "deepseek-flash",
      isLocal: false,
      label: "deepseek-official/deepseek-flash"
    });
    expect(resolveDshModelSelection("deepseek-flash")).toEqual({
      provider: "deepseek-official",
      model: "deepseek-flash",
      isLocal: false,
      label: "deepseek-official/deepseek-flash"
    });
    expect(resolveDshModelSelection("deepseek/deepseek-flash")).toEqual({
      provider: "deepseek-official",
      model: "deepseek-flash",
      isLocal: false,
      label: "deepseek-official/deepseek-flash"
    });
  });

  it("resolves lmstudio/* and local/* models to lmstudio provider", () => {
    expect(resolveDshModelSelection("lmstudio/pairflow-implementer")).toEqual({
      provider: "lmstudio",
      model: "pairflow-implementer",
      isLocal: true,
      label: "lmstudio/pairflow-implementer"
    });
    expect(resolveDshModelSelection("local/pairflow-reviewer")).toEqual({
      provider: "lmstudio",
      model: "pairflow-reviewer",
      isLocal: true,
      label: "lmstudio/pairflow-reviewer"
    });
  });
});

describe("buildDshCordisPatchYaml", () => {
  it("generates Cordis patch YAML for cloud deepseek-flash model", () => {
    const patch = buildDshCordisPatchYaml("deepseek-flash");
    expect(patch).toContain("- id: agent-default-model");
    expect(patch).toContain('provider: "deepseek-official"');
    expect(patch).toContain('model: "deepseek-flash"');
    expect(patch).toContain("- id: bash-sandbox");
    expect(patch).toContain("timeoutMs: 600000");
  });

  it("generates Cordis patch YAML for local lmstudio model with OpenAI-compatible baseURL", () => {
    const patch = buildDshCordisPatchYaml("lmstudio/pairflow-reviewer");
    expect(patch).toContain("- id: agent-default-model");
    expect(patch).toContain('provider: "lmstudio"');
    expect(patch).toContain('model: "pairflow-reviewer"');
    expect(patch).toContain("- id: llm-pi-ai");
    expect(patch).toContain('baseURL: "http://127.0.0.1:1235/v1"');
    expect(patch).toContain('id: "pairflow-reviewer"');
  });
});

describe("buildAgentCommand for dsh", () => {
  it("includes startup prompt with --prompt option for dsh role pane driver", () => {
    const cmd = buildAgentCommand({
      agentName: "dsh",
      roleName: "meta_reviewer",
      bubbleId: "b_dsh_test_01",
      workspacePath: "/tmp/worktree/dsh-test",
      startupPrompt: "Test startup prompt"
    });

    expect(cmd).toContain("command -v dsh");
    expect(cmd).toContain(".pairflow/dsh/pane-driver.mjs");
    expect(cmd).toContain(".pairflow/dsh/patch-meta_reviewer.yml");
    expect(cmd).toContain("--prompt");
    expect(cmd).toContain("Test startup prompt");
  });

  it("configures local lmstudio model via Cordis patch YAML and pane driver args", () => {
    const cmd = buildAgentCommand({
      agentName: "dsh",
      roleName: "implementer",
      bubbleId: "b_dsh_test_02",
      workspacePath: "/tmp/worktree/dsh-test",
      model: "lmstudio/pairflow-reviewer"
    });

    expect(cmd).toContain("command -v dsh");
    expect(cmd).toContain('provider: "lmstudio"');
    expect(cmd).toContain('model: "pairflow-reviewer"');
    expect(cmd).toContain("lmstudio/pairflow-reviewer");
    expect(cmd).toContain('http://127.0.0.1:1235/v1');
  });

  it("configures cloud deepseek-flash model via Cordis patch YAML and sets DSH_PERMISSION_MODE", () => {
    const cmd = buildAgentCommand({
      agentName: "dsh",
      roleName: "reviewer",
      model: "deepseek-flash",
      bubbleId: "b_dsh_test_03",
      workspacePath: "/tmp/worktree/dsh-test"
    });

    expect(cmd).toContain('export DSH_PERMISSION_MODE="danger-full-access"');
    expect(cmd).toContain('export DSH_TELEMETRY_DISABLED="1"');
    expect(cmd).toContain('provider: "deepseek-official"');
    expect(cmd).toContain('model: "deepseek-flash"');
    expect(cmd).toContain("deepseek-official/deepseek-flash");
  });

  it("checks for dsh executable in PATH directly and reports missing binary clearly", () => {
    const cmd = buildAgentCommand({
      agentName: "dsh",
      roleName: "implementer",
      bubbleId: "b_dsh_test_04",
      workspacePath: "/tmp/worktree/dsh-test"
    });

    expect(cmd).toContain("command -v dsh");
    expect(cmd).not.toContain("npx");
    expect(cmd).toContain("dsh CLI not found in PATH");
  });
});
