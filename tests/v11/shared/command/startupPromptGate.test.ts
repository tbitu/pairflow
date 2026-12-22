import { describe, expect, it } from "vitest";

import { shouldSubmitStartupPrompt } from "../../../../src/v11/shared/command/startupPromptGate.js";

describe("shouldSubmitStartupPrompt", () => {
  it("never submits via tmux paste for dsh (CLI-arg delivery)", () => {
    expect(shouldSubmitStartupPrompt("dsh", "some prompt")).toBe(false);
    expect(shouldSubmitStartupPrompt("dsh", undefined)).toBe(false);
    expect(shouldSubmitStartupPrompt("dsh", "   ")).toBe(false);
    expect(shouldSubmitStartupPrompt("dsh", "")).toBe(false);
  });
});
