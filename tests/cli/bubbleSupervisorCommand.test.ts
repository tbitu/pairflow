import { describe, expect, it, vi } from "vitest";

import {
  getBubbleSupervisorHelpText,
  parseBubbleSupervisorCommandOptions,
  runBubbleSupervisorCommand
} from "../../src/cli/commands/bubble/supervisor.js";
import type {
  createBubbleSupervisor,
  resolveBubbleById
} from "../../src/v11/defaults/supervisor/bubbleSupervisorDefaults.js";
import type { BubbleSupervisor } from "../../src/v11/application/supervisor/bubbleSupervisor.js";

describe("parseBubbleSupervisorCommandOptions", () => {
  it("parses required id and optional flags", () => {
    const parsed = parseBubbleSupervisorCommandOptions([
      "--id",
      "b_sup_01",
      "--repo",
      "/tmp/repo",
      "--provider",
      "deepseek-official",
      "--model",
      "deepseek-flash",
      "--patch",
      "/tmp/patch.yml"
    ]);

    expect(parsed.help).toBe(false);
    if (!parsed.help) {
      expect(parsed.id).toBe("b_sup_01");
      expect(parsed.repo).toBe("/tmp/repo");
      expect(parsed.provider).toBe("deepseek-official");
      expect(parsed.model).toBe("deepseek-flash");
      expect(parsed.patch).toBe("/tmp/patch.yml");
    }
  });

  it("requires --id", () => {
    expect(() => parseBubbleSupervisorCommandOptions([])).toThrow(/Missing required option: --id/u);
  });

  it("handles --help", () => {
    const parsed = parseBubbleSupervisorCommandOptions(["--help"]);
    expect(parsed.help).toBe(true);
    expect(getBubbleSupervisorHelpText()).toContain("pairflow bubble supervisor");
  });
});

describe("runBubbleSupervisorCommand", () => {
  it("starts supervisor, runs loop, and stops cleanly", async () => {
    const startSpy = vi.fn().mockResolvedValue(undefined);
    const runLoopSpy = vi.fn().mockResolvedValue({ kind: "EMIT_SUCCESS" });
    const stopSpy = vi.fn().mockResolvedValue(undefined);

    const mockSupervisor = {
      start: startSpy,
      runLoop: runLoopSpy,
      stop: stopSpy
    } as unknown as BubbleSupervisor;

    const createSupervisorMock = vi.fn().mockReturnValue(mockSupervisor);
    const resolveBubbleMock = vi.fn().mockResolvedValue({
      bubbleId: "b_sup_02",
      bubblePaths: {
        worktreePath: "/tmp/worktree"
      }
    });

    const exitCode = await runBubbleSupervisorCommand(
      ["--id", "b_sup_02"],
      "/tmp",
      {
        resolveBubbleById: resolveBubbleMock as unknown as typeof resolveBubbleById,
        createBubbleSupervisor: createSupervisorMock as unknown as typeof createBubbleSupervisor
      }
    );

    expect(exitCode).toBe(0);
    expect(resolveBubbleMock).toHaveBeenCalledWith({
      bubbleId: "b_sup_02",
      cwd: "/tmp"
    });
    expect(createSupervisorMock).toHaveBeenCalledWith("b_sup_02", {
      worktreePath: "/tmp/worktree",
      provider: undefined,
      model: undefined,
      patchFilePath: undefined
    });
    expect(startSpy).toHaveBeenCalled();
    expect(runLoopSpy).toHaveBeenCalled();
    expect(stopSpy).toHaveBeenCalled();
  });

  it("calls supervisor.stop() and exits with code 1 when runLoop throws", async () => {
    const startSpy = vi.fn().mockResolvedValue(undefined);
    const runLoopSpy = vi.fn().mockRejectedValue(new Error("unexpected loop crash"));
    const stopSpy = vi.fn().mockResolvedValue(undefined);

    const mockSupervisor = {
      start: startSpy,
      runLoop: runLoopSpy,
      stop: stopSpy
    } as unknown as BubbleSupervisor;

    const createSupervisorMock = vi.fn().mockReturnValue(mockSupervisor);
    const resolveBubbleMock = vi.fn().mockResolvedValue({
      bubbleId: "b_crash",
      bubblePaths: {
        worktreePath: "/tmp/worktree"
      }
    });

    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const exitCode = await runBubbleSupervisorCommand(
      ["--id", "b_crash"],
      "/tmp",
      {
        resolveBubbleById: resolveBubbleMock as unknown as typeof resolveBubbleById,
        createBubbleSupervisor: createSupervisorMock as unknown as typeof createBubbleSupervisor
      }
    );

    stderrSpy.mockRestore();

    expect(exitCode).toBe(1);
    expect(stopSpy).toHaveBeenCalled();
  });
});
