import { describe, expect, it, vi } from "vitest";

import {
  getTopologySlotPaneIndexForRole
} from "../../../../src/v11/shared/role/registry/topologySlotCatalog.js";
import {
  resolveMetaReviewerPaneWarning
} from "../../../../src/v11/application/metaReviewGate/metaReviewGatePaneBinding.js";
import {
  resolveCleanRerunPaneBinding
} from "../../../../src/v11/application/metaReviewGate/internal/cleanRerun/metaReviewGateCleanRerunPaneBinding.js";
import type {
  SetMetaReviewerPaneBindingPort
} from "../../../../src/v11/ports/runtimeSessions.js";
import type {
  ResolveMetaReviewerPaneWarningInput
} from "../../../../src/v11/shared/metaReviewGate/metaReviewGateRuntimeCapabilities.js";
describe("metaReviewGatePaneBinding", () => {
  it("returns runtime-unavailable when agent command builder is missing", async () => {
    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: vi.fn(),
      notifySubmissionRequest: vi.fn(),
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_missing_builder",
      round: 1,
      now: new Date("2026-04-13T00:00:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_missing_builder/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh"
    });

    expect(result).toEqual({
      delivery: {
        status: "failed",
        reasonCode: "META_REVIEWER_PANE_RUNTIME_UNAVAILABLE",
        message: "meta-review gate pane binding is missing agent command builder."
      },
      shouldDeactivate: false
    });
  });

  it("returns runtime-unavailable when respawn capability is missing", async () => {
    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: vi.fn(),
      notifySubmissionRequest: vi.fn(),
      runtime: {
        paneBinding: {
          buildAgentCommand: vi.fn(() => "opencode meta-review")
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_missing_respawn",
      round: 1,
      now: new Date("2026-04-13T00:00:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_missing_respawn/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh"
    });

    expect(result).toEqual({
      delivery: {
        status: "failed",
        reasonCode: "META_REVIEWER_PANE_RUNTIME_UNAVAILABLE",
        message: "meta-review gate pane binding is missing respawn capability."
      },
      shouldDeactivate: false
    });
  });

  it("returns pane-unavailable without deactivation when no runtime session can be bound", async () => {
    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: vi.fn(async () => ({
        updated: false as const,
        reason: "no_runtime_session" as const
      })),
      notifySubmissionRequest: vi.fn(),
      runtime: {
        paneBinding: {
          buildAgentCommand: vi.fn(() => "opencode meta-review"),
          tmux: {
            runner: vi.fn(),
            respawnPaneCommand: vi.fn(async () => undefined)
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_no_runtime",
      round: 1,
      now: new Date("2026-04-13T00:00:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_no_runtime/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh"
    });

    expect(result).toEqual({
      delivery: {
        status: "failed",
        reasonCode: "META_REVIEWER_PANE_UNAVAILABLE",
        message: "META_REVIEWER_PANE_UNAVAILABLE: no_runtime_session"
      },
      shouldDeactivate: false
    });
  });

  it("confirms durable handoff path without pane respawn when no record update is required", async () => {
    const respawnPaneCommand = vi.fn();
    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: vi.fn(async () => ({
        updated: true as const,
        reason: "durable_handoff_only" as const
      })),
      runtime: {
        paneBinding: {
          buildAgentCommand: vi.fn(() => "opencode meta-review"),
          tmux: {
            runner: vi.fn(),
            respawnPaneCommand
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_durable_handoff",
      round: 1,
      now: new Date("2026-04-13T00:00:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_durable_handoff/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh"
    });

    expect(result).toEqual({
      delivery: {
        status: "confirmed",
        reasonCode: null,
        message: "meta-review submit request uses durable handoff only; no pane binding update required."
      },
      shouldDeactivate: false
    });
    expect(respawnPaneCommand).not.toHaveBeenCalled();
  });

  it("fails closed when pane binding reports updated without record or durable handoff reason", async () => {
    const notifySubmissionRequest = vi.fn();
    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: vi.fn(async () => (
        { updated: true as const } as unknown as Awaited<
          ReturnType<SetMetaReviewerPaneBindingPort>
        >
      )),
      notifySubmissionRequest,
      runtime: {
        paneBinding: {
          buildAgentCommand: vi.fn(() => "opencode meta-review"),
          tmux: {
            runner: vi.fn(),
            respawnPaneCommand: vi.fn(async () => undefined)
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_invalid_updated_without_record",
      round: 1,
      now: new Date("2026-04-13T00:00:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_invalid_updated_without_record/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh"
    });

    expect(result).toEqual({
      delivery: {
        status: "failed",
        reasonCode: "META_REVIEWER_PANE_RUNTIME_UNAVAILABLE",
        message: "meta-review gate pane binding updated without runtime session record authority."
      },
      shouldDeactivate: false
    });
    expect(notifySubmissionRequest).not.toHaveBeenCalled();
  });

  it("passes explicit meta-reviewer MCP policy into the pane command builder", async () => {
    const buildAgentCommand = vi.fn(
      (input: { roleName?: string; roleMcpPolicy?: string }) => {
        expect(input.roleName).toBe("meta_reviewer");
        expect(input.roleMcpPolicy).toBe("enabled");
        return "opencode meta-review";
      }
    );
    const respawnPaneCommand = vi.fn(async () => undefined);

    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: async () => ({
        updated: true,
        record: {
          bubbleId: "b_meta_review_gate_mcp_policy",
          repoPath: "/repo",
          worktreePath: "/legacy/worktree",
          workspacePath: "/runtime/workspace",
          workspaceKind: "worktree" as const,
          tmuxSessionName: "pf-b_meta_review_gate_mcp_policy",
          updatedAt: "2026-04-13T00:00:00.000Z",
          metaReviewerPane: {
            role: "meta-reviewer",
            paneIndex: 3,
            active: true,
            updatedAt: "2026-04-13T00:00:00.000Z"
          }
        }
      }),
      runtime: {
        paneBinding: {
          buildAgentCommand,
          tmux: {
            runner: vi.fn(),
            respawnPaneCommand
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_mcp_policy",
      round: 2,
      now: new Date("2026-04-13T00:00:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_mcp_policy/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh",
      metaReviewerMcpPolicy: "enabled"
    });

    expect(result.delivery.status).toBe("confirmed");
    expect(buildAgentCommand).toHaveBeenCalledTimes(1);
    expect(respawnPaneCommand).toHaveBeenCalledTimes(1);
  });

  it("threads bubble-local meta-reviewer MCP policy through clean-rerun pane binding", async () => {
    const observedPolicies: unknown[] = [];
    const result = await resolveCleanRerunPaneBinding({
      routeInput: {
        finalizeInput: {
          setMetaReviewerPane: vi.fn(),
          resolvePaneWarning: async (input: ResolveMetaReviewerPaneWarningInput) => {
            observedPolicies.push(input.metaReviewerMcpPolicy);
            return {
              delivery: {
                status: "confirmed" as const,
                reasonCode: null,
                message: "ok"
              },
              shouldDeactivate: false
            };
          },
          now: new Date("2026-04-13T00:00:00.000Z"),
          resolved: {
            bubbleId: "b_meta_review_clean_rerun_mcp_policy",
            bubblePaths: {
              sessionsPath: "/repo/.pairflow/runtime/sessions.json",
              taskArtifactPath:
                "/repo/.pairflow/bubbles/b_meta_review_clean_rerun_mcp_policy/artifacts/task.md"
            },
            bubbleConfig: {
              pairflow_command_profile: "external",
              agents: {
                implementer: "dsh",
                reviewer: "dsh",
                meta_reviewer: "dsh"
              },
              role_mcp: {
                implementer: "disabled",
                reviewer: "disabled",
                meta_reviewer: "enabled"
              }
            }
          }
        }
      },
      kickoffResult: {
        route: "meta_review_running",
        state: {
          round: 4
        }
      },
      metaReviewRunningState: {
        state: {
          round: 4
        },
        fingerprint: "fp"
      }
    } as unknown as Parameters<typeof resolveCleanRerunPaneBinding>[0]);

    expect("route" in result).toBe(false);
    expect(observedPolicies).toEqual(["enabled"]);
  });

  it("fails closed when runtime workspace authority is absent", async () => {
    const buildAgentCommand = vi.fn(
      (input: { startupPrompt?: string | undefined }) => {
        void input;
        return "opencode meta-review";
      }
    );
    const notifySubmissionRequest = vi.fn(async () => ({
      status: "confirmed" as const,
      reasonCode: null,
      message: "delivered"
    }));
    const respawnPaneCommand = vi.fn(async () => undefined);

    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: async () => ({
        updated: true,
        record: {
          bubbleId: "b_meta_review_gate_legacy_workspace",
          repoPath: "/repo",
          worktreePath: "/legacy/worktree",
          tmuxSessionName: "pf-b_meta_review_gate_legacy_workspace",
          updatedAt: "2026-04-13T00:00:00.000Z",
          metaReviewerPane: {
            role: "meta-reviewer",
            paneIndex: 3,
            active: true,
            updatedAt: "2026-04-13T00:00:00.000Z"
          }
        }
      }),
      notifySubmissionRequest,
      runtime: {
        paneBinding: {
          buildAgentCommand,
          tmux: {
            runner: vi.fn(),
            respawnPaneCommand
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_legacy_workspace",
      round: 2,
      now: new Date("2026-04-13T00:00:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_legacy_workspace/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh"
    });

    expect(result).toEqual({
      delivery: {
        status: "failed",
        reasonCode: "META_REVIEWER_PANE_UNAVAILABLE",
        message:
          "META_REVIEWER_PANE_UNAVAILABLE: Bubble b_meta_review_gate_legacy_workspace cannot bind meta-review pane because runtime workspace authority is empty."
      },
      shouldDeactivate: true
    });
    expect(buildAgentCommand).not.toHaveBeenCalled();
    expect(respawnPaneCommand).not.toHaveBeenCalled();
    expect(notifySubmissionRequest).not.toHaveBeenCalled();
  });

  it("fails closed when clone-mode session has no canonical workspace authority", async () => {
    const notifySubmissionRequest = vi.fn(async () => ({
      status: "confirmed" as const,
      reasonCode: null,
      message: "delivered"
    }));
    const respawnPaneCommand = vi.fn(async () => undefined);

    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: async () => ({
        updated: true,
        record: {
          bubbleId: "b_meta_review_gate_clone_fallback_forbidden",
          repoPath: "/repo",
          worktreePath: "/legacy/worktree",
          workspaceKind: "clone",
          tmuxSessionName: "pf-b_meta_review_gate_clone_fallback_forbidden",
          updatedAt: "2026-04-13T00:05:00.000Z",
          metaReviewerPane: {
            role: "meta-reviewer",
            paneIndex: 3,
            active: true,
            updatedAt: "2026-04-13T00:05:00.000Z"
          }
        }
      }),
      notifySubmissionRequest,
      runtime: {
        paneBinding: {
          buildAgentCommand: vi.fn(() => "opencode meta-review"),
          tmux: {
            runner: vi.fn(),
            respawnPaneCommand
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_clone_fallback_forbidden",
      round: 2,
      now: new Date("2026-04-13T00:05:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_clone_fallback_forbidden/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh"
    });

    expect(result).toEqual({
      delivery: {
        status: "failed",
        reasonCode: "META_REVIEWER_PANE_UNAVAILABLE",
        message:
          "META_REVIEWER_PANE_UNAVAILABLE: Bubble b_meta_review_gate_clone_fallback_forbidden cannot bind meta-review pane because runtime workspace authority is empty."
      },
      shouldDeactivate: true
    });
    expect(respawnPaneCommand).not.toHaveBeenCalled();
    expect(notifySubmissionRequest).not.toHaveBeenCalled();
  });

  it("returns a failed delivery and preserves deactivation when pane respawn fails", async () => {
    const notifySubmissionRequest = vi.fn(async () => ({
      status: "confirmed" as const,
      reasonCode: null,
      message: "delivered"
    }));

    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: async () => ({
        updated: true,
        record: {
          bubbleId: "b_meta_review_gate_respawn_fail",
          repoPath: "/repo",
          worktreePath: "/worktree",
          workspacePath: "/workspace",
          workspaceKind: "clone",
          tmuxSessionName: "pf-b_meta_review_gate_respawn_fail",
          updatedAt: "2026-04-13T00:10:00.000Z",
          metaReviewerPane: {
            role: "meta-reviewer",
            paneIndex: 4,
            active: true,
            updatedAt: "2026-04-13T00:10:00.000Z"
          }
        }
      }),
      notifySubmissionRequest,
      runtime: {
        paneBinding: {
          buildAgentCommand: vi.fn(() => "opencode meta-review"),
          tmux: {
            runner: vi.fn(),
            respawnPaneCommand: vi.fn(async () => {
              throw new Error("respawn denied");
            })
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_respawn_fail",
      round: 3,
      now: new Date("2026-04-13T00:10:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_respawn_fail/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh",
      metaReviewerMcpPolicy: "enabled"
    });

    expect(result.shouldDeactivate).toBe(true);
    expect(result.delivery).toEqual({
      status: "failed",
      reasonCode: "META_REVIEWER_PANE_RESPAWN_FAILED",
      message: "META_REVIEWER_PANE_RESPAWN_FAILED: respawn denied"
    });
    expect(notifySubmissionRequest).not.toHaveBeenCalled();
  });

  it("confirms launch-prompt delivery without post-respawn notify capability", async () => {
    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: async () => ({
        updated: true,
        record: {
          bubbleId: "b_meta_review_gate_notify_missing_after_respawn",
          repoPath: "/repo",
          worktreePath: "/worktree",
          workspacePath: "/workspace",
          workspaceKind: "clone",
          tmuxSessionName: "pf-b_meta_review_gate_notify_missing_after_respawn",
          updatedAt: "2026-04-13T00:12:00.000Z",
          metaReviewerPane: {
            role: "meta-reviewer",
            paneIndex: 4,
            active: true,
            updatedAt: "2026-04-13T00:12:00.000Z"
          }
        }
      }),
      runtime: {
        paneBinding: {
          buildAgentCommand: vi.fn(() => "opencode meta-review"),
          tmux: {
            runner: vi.fn(),
            respawnPaneCommand: vi.fn(async () => undefined)
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_notify_missing_after_respawn",
      round: 3,
      now: new Date("2026-04-13T00:12:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_notify_missing_after_respawn/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh",
      metaReviewerMcpPolicy: "enabled"
    });

    expect(result).toEqual({
      delivery: {
        status: "confirmed",
        reasonCode: null,
        message: "meta-review submit request delivered as meta-reviewer launch prompt."
      },
      shouldDeactivate: true
    });
  });

  it("passes metadata (bubbleId, round, taskPath, repoPath) to buildAgentCommand for agent situational awareness", async () => {
    const paneRunner = vi.fn();
    const buildAgentCommand = vi.fn(
      (input: { round?: number; repoPath?: string; taskArtifactPath?: string }) => {
        // Phase 4: Agent receives metadata, not pre-built prompt.
        // opencode uses this metadata to reconstruct situational context internally.
        expect(input.round).toBe(4);
        expect(input.repoPath).toBe("/repo");
        expect(input.taskArtifactPath).toBe("/repo/.pairflow/bubbles/b_meta_review_gate_notify_forwarding/artifacts/task.md");
        return "codex meta-review";
      }
    );
    const respawnPaneCommand = vi.fn(async () => undefined);
    const notifySubmissionRequest = vi.fn(async () => ({
      status: "confirmed" as const,
      reasonCode: null,
      message: "delivered"
    }));

    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: async () => ({
        updated: true,
        record: {
          bubbleId: "b_meta_review_gate_notify_forwarding",
          repoPath: "/repo",
          worktreePath: "/worktree",
          workspacePath: "/workspace",
          workspaceKind: "clone",
          tmuxSessionName: "pf-b_meta_review_gate_notify_forwarding",
          updatedAt: "2026-04-13T00:15:00.000Z",
          metaReviewerPane: {
            role: "meta-reviewer",
            paneIndex: 5,
            active: true,
            updatedAt: "2026-04-13T00:15:00.000Z"
          }
        }
      }),
      notifySubmissionRequest,
      runtime: {
        paneBinding: {
          buildAgentCommand,
          tmux: {
            runner: paneRunner,
            respawnPaneCommand
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_notify_forwarding",
      round: 4,
      now: new Date("2026-04-13T00:15:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_notify_forwarding/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh",
      metaReviewerMcpPolicy: "enabled"
    });

    expect(result).toEqual({
      delivery: {
        status: "confirmed",
        reasonCode: null,
        message: "meta-review submit request delivered as meta-reviewer launch prompt."
      },
      shouldDeactivate: true
    });
    expect(buildAgentCommand).toHaveBeenCalledTimes(1);
    expect(respawnPaneCommand).toHaveBeenCalledWith({
      sessionName: "pf-b_meta_review_gate_notify_forwarding",
      paneIndex: getTopologySlotPaneIndexForRole("meta_reviewer"),
      cwd: "/workspace",
      command: "codex meta-review",
      runner: paneRunner
    });
    expect(notifySubmissionRequest).not.toHaveBeenCalled();
  });

  it("passes metadata fields to buildAgentCommand for opencode meta-reviewer agent context", async () => {
    const paneRunner = vi.fn();
    const buildAgentCommand = vi.fn(
      (input: { round?: number; repoPath?: string; taskArtifactPath?: string }) => {
        // Phase 4: opencode receives metadata for situational awareness, not pre-built prompt
        expect(input.round).toBe(4);
        expect(input.repoPath).toBe("/repo");
        return "opencode meta-review";
      }
    );
    const respawnPaneCommand = vi.fn(async () => undefined);

    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: async () => ({
        updated: true,
        record: {
          bubbleId: "b_meta_review_gate_notify_opencode",
          repoPath: "/repo",
          worktreePath: "/worktree",
          workspacePath: "/workspace",
          workspaceKind: "clone",
          tmuxSessionName: "pf-b_meta_review_gate_notify_opencode",
          updatedAt: "2026-04-13T00:15:00.000Z",
          metaReviewerPane: {
            role: "meta-reviewer",
            paneIndex: 5,
            active: true,
            updatedAt: "2026-04-13T00:15:00.000Z"
          }
        }
      }),
      notifySubmissionRequest: vi.fn(),
      runtime: {
        paneBinding: {
          buildAgentCommand,
          tmux: {
            runner: paneRunner,
            respawnPaneCommand
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_notify_opencode",
      round: 4,
      now: new Date("2026-04-13T00:15:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_notify_opencode/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh",
      metaReviewerMcpPolicy: "enabled"
    });

    expect(result.delivery.status).toBe("confirmed");
    expect(buildAgentCommand).toHaveBeenCalledTimes(1);
    // Phase 4: Verify metadata fields are passed (not pre-built prompt)
    const commandInput = buildAgentCommand.mock.calls[0]?.[0] as
      | { round?: number; repoPath?: string; taskArtifactPath?: string }
      | undefined;
    expect(commandInput?.round).toBe(4);
    expect(commandInput?.repoPath).toBe("/repo");
  });

  it("does not require notify runtime forwarding when request is delivered at launch", async () => {
    const paneRunner = vi.fn();
    const notifySubmissionRequest = vi.fn(async () => ({
      status: "confirmed" as const,
      reasonCode: null,
      message: "delivered"
    }));

    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: async () => ({
        updated: true,
        record: {
          bubbleId: "b_meta_review_gate_notify_runner_fallback",
          repoPath: "/repo",
          worktreePath: "/worktree",
          workspacePath: "/workspace",
          workspaceKind: "clone",
          tmuxSessionName: "pf-b_meta_review_gate_notify_runner_fallback",
          updatedAt: "2026-04-13T00:20:00.000Z",
          metaReviewerPane: {
            role: "meta-reviewer",
            paneIndex: 3,
            active: true,
            updatedAt: "2026-04-13T00:20:00.000Z"
          }
        }
      }),
      notifySubmissionRequest,
      runtime: {
        notify: {
          tmux: {
            sendSubmissionRequestMessage: vi.fn(async () => undefined),
            confirmSubmission: vi.fn(async () => false)
          }
        },
        paneBinding: {
          buildAgentCommand: vi.fn(() => "opencode meta-review"),
          tmux: {
            runner: paneRunner,
            respawnPaneCommand: vi.fn(async () => undefined)
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_notify_runner_fallback",
      round: 2,
      now: new Date("2026-04-13T00:20:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_notify_runner_fallback/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh",
      metaReviewerMcpPolicy: "enabled"
    });

    expect(result.delivery).toMatchObject({
      status: "confirmed",
      reasonCode: null
    });
    expect(paneRunner).not.toHaveBeenCalled();
    expect(notifySubmissionRequest).not.toHaveBeenCalled();
  });

  it("pastes prompt via tmux when meta-reviewer is reasonix without deactivating other panes", async () => {
    const paneRunner = vi.fn();
    const respawnPaneCommand = vi.fn(async () => undefined);
    const deactivateOtherRolePanes = vi.fn(async () => undefined);
    const waitForPaneReady = vi.fn(async () => true);
    const sendSubmissionRequestMessage = vi.fn(async () => undefined);

    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: async () => ({
        updated: true,
        reason: undefined,
        record: {
          bubbleId: "b_meta_review_gate_reasonix_01",
          repoPath: "/repo",
          worktreePath: "/runtime/workspace",
          workspacePath: "/runtime/workspace",
          workspaceKind: "worktree" as const,
          tmuxSessionName: "pf-b_meta_review_gate_reasonix_01",
          updatedAt: "2026-04-13T00:20:00.000Z",
          metaReviewerPane: {
            role: "meta-reviewer",
            paneIndex: 3,
            active: true,
            updatedAt: "2026-04-13T00:20:00.000Z"
          }
        }
      }),
      runtime: {
        paneBinding: {
          buildAgentCommand: vi.fn(() => "reasonix code --dir /runtime/workspace"),
          tmux: {
            runner: paneRunner,
            respawnPaneCommand,
            deactivateOtherRolePanes,
            waitForPaneReady,
            sendSubmissionRequestMessage,
            resolveAgentPaneAdapter: () => ({
              name: "dsh",
              waitForReady: waitForPaneReady,
              findLastPromptIndex: () => -1,
              hasVisiblePrompt: () => true,
              acceptTrustPrompt: async () => false,
              isBusy: () => false,
              clearSession: async () => true,
              resolvePasteOptions: () => ({ collapseNewlines: true }),
              supportsConcurrentPanes: true,
              startupPromptDelivery: "none",
              trustPromptHandling: "none",
              postEmitInterruption: "none",
              startupPasteSettleMs: 4000,
              minimalPastedGuidance: true,
              planWatchBackend: "dsh"
            })
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_reasonix_01",
      round: 2,
      now: new Date("2026-04-13T00:20:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_reasonix_01/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh",
      metaReviewerMcpPolicy: "enabled",
      configureRoleAgent: (role) => (role === "implementer" ? "dsh" : "dsh")
    });

    expect(deactivateOtherRolePanes).not.toHaveBeenCalled();
    expect(respawnPaneCommand).toHaveBeenCalledTimes(1);
    expect(waitForPaneReady).toHaveBeenCalledWith("dsh", expect.objectContaining({
      targetPane: "pf-b_meta_review_gate_reasonix_01:0.3"
    }));
    // Only one submission: the meta-review run request. No unconditional watchdog nudge.
    expect(sendSubmissionRequestMessage).toHaveBeenCalledTimes(1);
    expect(sendSubmissionRequestMessage).toHaveBeenNthCalledWith(
      1,
      paneRunner,
      "pf-b_meta_review_gate_reasonix_01:0.3",
      expect.stringContaining("[pairflow] bubble=b_meta_review_gate_reasonix_01 meta-review request round=2."),
      expect.objectContaining({
        collapseNewlines: true
      })
    );
    expect(sendSubmissionRequestMessage).toHaveBeenNthCalledWith(
      1,
      paneRunner,
      "pf-b_meta_review_gate_reasonix_01:0.3",
      expect.stringContaining("Read role instructions now: /repo/.pairflow/bubbles/b_meta_review_gate_reasonix_01/artifacts/role-meta-reviewer.md."),
      expect.anything()
    );
    expect(result).toEqual({
      delivery: {
        status: "confirmed",
        reasonCode: null,
        message: "meta-review submit request delivered via tmux paste."
      },
      shouldDeactivate: true
    });
  });

  it("fails closed when reasonix meta-reviewer pane fails readiness polling after respawn", async () => {
    const paneRunner = vi.fn();
    const respawnPaneCommand = vi.fn(async () => undefined);
    const deactivateOtherRolePanes = vi.fn(async () => undefined);
    const waitForPaneReady = vi.fn(async () => false);
    const sendSubmissionRequestMessage = vi.fn(async () => undefined);

    const result = await resolveMetaReviewerPaneWarning({
      setMetaReviewerPane: async () => ({
        updated: true,
        reason: undefined,
        record: {
          bubbleId: "b_meta_review_gate_reasonix_not_ready",
          repoPath: "/repo",
          worktreePath: "/runtime/workspace",
          workspacePath: "/runtime/workspace",
          workspaceKind: "worktree" as const,
          tmuxSessionName: "pf-b_meta_review_gate_reasonix_not_ready",
          updatedAt: "2026-04-13T00:20:00.000Z",
          metaReviewerPane: {
            role: "meta-reviewer",
            paneIndex: 3,
            active: true,
            updatedAt: "2026-04-13T00:20:00.000Z"
          }
        }
      }),
      runtime: {
        paneBinding: {
          buildAgentCommand: vi.fn(() => "reasonix code --dir /runtime/workspace"),
          tmux: {
            runner: paneRunner,
            respawnPaneCommand,
            deactivateOtherRolePanes,
            waitForPaneReady,
            sendSubmissionRequestMessage,
            resolveAgentPaneAdapter: () => ({
              name: "dsh",
              waitForReady: waitForPaneReady,
              findLastPromptIndex: () => -1,
              hasVisiblePrompt: () => true,
              acceptTrustPrompt: async () => false,
              isBusy: () => false,
              clearSession: async () => true,
              resolvePasteOptions: () => ({ collapseNewlines: true }),
              supportsConcurrentPanes: true,
              startupPromptDelivery: "none",
              trustPromptHandling: "none",
              postEmitInterruption: "none",
              startupPasteSettleMs: 4000,
              minimalPastedGuidance: true,
              planWatchBackend: "dsh"
            })
          }
        }
      },
      sessionsPath: "/repo/.pairflow/runtime/sessions.json",
      bubbleId: "b_meta_review_gate_reasonix_not_ready",
      round: 1,
      now: new Date("2026-04-13T00:20:00.000Z"),
      taskArtifactPath: "/repo/.pairflow/bubbles/b_meta_review_gate_reasonix_not_ready/artifacts/task.md",
      pairflowCommandProfile: "external",
      metaReviewerAgent: "dsh",
      metaReviewerMcpPolicy: "enabled"
    });

    expect(deactivateOtherRolePanes).not.toHaveBeenCalled();
    expect(respawnPaneCommand).toHaveBeenCalledTimes(1);
    expect(waitForPaneReady).toHaveBeenCalledTimes(1);
    expect(sendSubmissionRequestMessage).not.toHaveBeenCalled();
    expect(result).toEqual({
      delivery: {
        status: "failed",
        reasonCode: "META_REVIEWER_PANE_RESPAWN_FAILED",
        message: "META_REVIEWER_PANE_RESPAWN_FAILED: meta-reviewer pane failed readiness check after respawn."
      },
      shouldDeactivate: true
    });
  });

});
