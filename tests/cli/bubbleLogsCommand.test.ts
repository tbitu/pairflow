import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getBubbleLogsHelpText,
  parseBubbleLogsCommandOptions,
  runBubbleLogsCommand
} from "../../src/cli/commands/bubble/logs.js";
import { BubbleLogPipeline } from "../../src/v11/infrastructure/logging/bubbleLogPipeline.js";

const TEST_LOG_DIR = join(process.cwd(), ".pairflow", "test-logs", "cli-test-bubble");

describe("bubble logs CLI command", () => {
  beforeEach(async () => {
    await rm(TEST_LOG_DIR, { recursive: true, force: true });
  });

  afterEach(async () => {
    await rm(TEST_LOG_DIR, { recursive: true, force: true });
  });

  it("parses positional bubble id and flags", () => {
    const parsed = parseBubbleLogsCommandOptions([
      "my-bubble",
      "--role",
      "implementer",
      "--round",
      "3",
      "--step",
      "10",
      "--tools-only",
      "--raw"
    ]);

    expect(parsed.help).toBe(false);
    if (!parsed.help) {
      expect(parsed.id).toBe("my-bubble");
      expect(parsed.role).toBe("implementer");
      expect(parsed.round).toBe(3);
      expect(parsed.step).toBe(10);
      expect(parsed.toolsOnly).toBe(true);
      expect(parsed.raw).toBe(true);
      expect(parsed.thoughts).toBe(true);
    }
  });

  it("parses --id and --no-thoughts", () => {
    const parsed = parseBubbleLogsCommandOptions([
      "--id",
      "bubble-xyz",
      "--no-thoughts"
    ]);

    expect(parsed.help).toBe(false);
    if (!parsed.help) {
      expect(parsed.id).toBe("bubble-xyz");
      expect(parsed.thoughts).toBe(false);
    }
  });

  it("returns help text when --help is passed", () => {
    const parsed = parseBubbleLogsCommandOptions(["--help"]);
    expect(parsed.help).toBe(true);

    const helpText = getBubbleLogsHelpText();
    expect(helpText).toContain("pairflow bubble logs [bubble-id] [options]");
    expect(helpText).toContain("--follow");
    expect(helpText).toContain("--role");
  });

  it("throws when bubble id is missing", () => {
    expect(() => parseBubbleLogsCommandOptions([])).toThrow("LOGS_ID_REQUIRED");
  });

  it("reads and prints formatted log lines", async () => {
    // Populate test logs
    const pipeline = new BubbleLogPipeline("cli-test-bubble", {
      logDir: TEST_LOG_DIR,
      enableJournald: false
    });

    await pipeline.append({
      bubbleId: "cli-test-bubble",
      role: "implementer",
      round: 1,
      step: 1,
      kind: "thought",
      payload: { content: "Drafting the implementation" }
    });

    await pipeline.append({
      bubbleId: "cli-test-bubble",
      role: "implementer",
      round: 1,
      step: 2,
      kind: "tool_call",
      payload: { name: "bash", input: "git status" }
    });

    await pipeline.close();

    const lines: string[] = [];
    const exitCode = await runBubbleLogsCommand(
      {
        id: "cli-test-bubble",
        role: "implementer",
        logDir: TEST_LOG_DIR,
        help: false
      },
      {},
      (line) => lines.push(line)
    );

    expect(exitCode).toBe(0);
    expect(lines.length).toBe(2);
    expect(lines[0]).toContain("[r1][s1] [THOUGHT] Drafting the implementation");
    expect(lines[1]).toContain("[r1][s2] [TOOL_CALL] bash \"git status\"");
  });

  it("reads and prints raw JSON lines when --raw is specified", async () => {
    const pipeline = new BubbleLogPipeline("cli-test-bubble", {
      logDir: TEST_LOG_DIR,
      enableJournald: false
    });

    await pipeline.append({
      bubbleId: "cli-test-bubble",
      role: "reviewer",
      round: 2,
      kind: "status",
      payload: { status: "running" }
    });
    await pipeline.close();

    const lines: string[] = [];
    const exitCode = await runBubbleLogsCommand(
      {
        id: "cli-test-bubble",
        logDir: TEST_LOG_DIR,
        raw: true,
        help: false
      },
      {},
      (line) => lines.push(line)
    );

    expect(exitCode).toBe(0);
    expect(lines.length).toBe(1);
    const parsed = JSON.parse(lines[0]!) as { role: string; kind: string };
    expect(parsed.role).toBe("reviewer");
    expect(parsed.kind).toBe("status");
  });
});
