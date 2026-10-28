import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  BubbleLogPipeline,
  formatLogEntryMessage
} from "../../../../src/v11/infrastructure/logging/bubbleLogPipeline.js";

const TEST_LOG_DIR = join(process.cwd(), ".pairflow", "test-logs", "test-bubble-1");

describe("BubbleLogPipeline", () => {
  beforeEach(async () => {
    await rm(TEST_LOG_DIR, { recursive: true, force: true });
  });

  afterEach(async () => {
    await rm(TEST_LOG_DIR, { recursive: true, force: true });
  });

  it("formats log entry messages for thoughts, tool calls, and statuses", () => {
    const thoughtMsg = formatLogEntryMessage({
      bubbleId: "b1",
      role: "implementer",
      round: 1,
      step: 12,
      kind: "thought",
      payload: { content: "Inspecting codebase architecture" }
    });
    expect(thoughtMsg).toContain("[r1][s12] [THOUGHT] Inspecting codebase architecture");

    const toolMsg = formatLogEntryMessage({
      bubbleId: "b1",
      role: "implementer",
      round: 1,
      step: 13,
      kind: "tool_call",
      payload: { name: "bash", input: "git status" }
    });
    expect(toolMsg).toContain("[r1][s13] [TOOL_CALL] bash \"git status\"");

    const statusMsg = formatLogEntryMessage({
      bubbleId: "b1",
      role: "reviewer",
      round: 2,
      kind: "status",
      payload: { status: "idle" }
    });
    expect(statusMsg).toContain("[r2] [STATUS] status -> idle");
  });

  it("appends log entries to role-specific and combined NDJSON files and reads them back", async () => {
    const pipeline = new BubbleLogPipeline("test-bubble-1", {
      logDir: TEST_LOG_DIR,
      enableJournald: false
    });

    await pipeline.append({
      bubbleId: "test-bubble-1",
      role: "implementer",
      round: 1,
      step: 1,
      kind: "thought",
      message: "First thought"
    });

    await pipeline.append({
      bubbleId: "test-bubble-1",
      role: "reviewer",
      round: 1,
      step: 2,
      kind: "status",
      message: "Reviewer idle"
    });

    // Read combined entries
    const combined = await pipeline.readEntries();
    expect(combined.length).toBe(2);
    expect(combined[0]?.message).toBe("First thought");
    expect(combined[1]?.message).toBe("Reviewer idle");

    // Read implementer entries only
    const implementerEntries = await pipeline.readEntries({ role: "implementer" });
    expect(implementerEntries.length).toBe(1);
    expect(implementerEntries[0]?.role).toBe("implementer");

    // Read with filter
    const thoughtsOnly = await pipeline.readEntries({ kind: "thought" });
    expect(thoughtsOnly.length).toBe(1);
    expect(thoughtsOnly[0]?.kind).toBe("thought");

    await pipeline.close();
  });

  it("handles graceful close and multiple append cycles safely", async () => {
    const pipeline = new BubbleLogPipeline("test-bubble-1", {
      logDir: TEST_LOG_DIR,
      enableJournald: false
    });

    await pipeline.append({
      bubbleId: "test-bubble-1",
      role: "implementer",
      round: 1,
      kind: "lifecycle",
      message: "Supervisor started"
    });

    await pipeline.close();

    // After close, appends are safe no-ops
    await pipeline.append({
      bubbleId: "test-bubble-1",
      role: "implementer",
      round: 1,
      kind: "lifecycle",
      message: "Should be ignored"
    });

    const entries = await pipeline.readEntries();
    expect(entries.length).toBe(1);
  });
});
