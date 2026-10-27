---
plan_id: headless-agent-daemon-and-observability
created_on: 2026-10-27
plan_status: active
status: open
---

# Architecture Plan: Headless Agent Daemon, JSON-RPC IPC & Modern Observability for Pairflow

## 1. Executive Summary & Protocol Decision

Pairflow currently controls agent runtimes by spawning terminal multiplexer (`tmux`) sessions, splitting panes, and injecting kickoff prompts by pasting characters into terminal buffers (`tmux send-keys`). This mechanism is fragile:
- Large prompts overflow terminal line buffers and create ANSI wrapping artifacts.
- Agent readiness and busy states must be inferred by regex-scraping terminal screens (`isPaneBusyOutput`, spinner detectors).
- Delivery confirmation relies on scraping scrollback for marker tokens (`confirmTmuxPaneMarkerSubmission`).
- Terminal-level watchdog processes can inadvertently terminate their own parent sessions during automated recovery.

This plan details the replacement of the tmux pane-driver architecture with a **Headless Agent Daemon** driven by structured stdio JSON-RPC IPC, integrated with `journald` and `.ndjson` structured logging, and equipped with dedicated terminal observability tools (`pairflow bubble logs -f` and `pairflow bubble status --watch`).

```mermaid
flowchart TD
    subgraph CLI ["Pairflow CLI & Observability"]
        CmdStatus["pairflow bubble status --watch"]
        CmdLogs["pairflow bubble logs -f"]
        CmdControl["pairflow bubble start / resume / emit"]
    end

    subgraph Supervisor ["Pairflow Bubble Supervisor Daemon"]
        SM["Bubble State Machine<br/>(Roles, Rounds, Gates)"]
        Channel["Agent Channel Manager<br/>(DshSdkChannel)"]
        LogSink["Log & Event Pipeline"]
    end

    subgraph Agents ["Headless Agent Runtimes (dsh)"]
        DshImp["dsh --profile sdk<br/>(Implementer)"]
        DshRev["dsh --profile sdk<br/>(Reviewer)"]
        DshMeta["dsh --profile sdk<br/>(Meta-Reviewer / Scouts)"]
    end

    subgraph Storage ["Logs & Journald"]
        NDJSON[".pairflow/bubbles/<id>/logs/*.ndjson"]
        Journald["journald / systemd-cat<br/>(tag: pairflow-<id>-<role>)"]
    end

    CmdControl -->|RPC / IPC| SM
    SM --> Channel
    Channel <-->|JSON-RPC 2.0 stdio| DshImp
    Channel <-->|JSON-RPC 2.0 stdio| DshRev
    Channel <-->|JSON-RPC 2.0 stdio| DshMeta

    DshImp -->|session.event / status| Channel
    DshRev -->|session.event / status| Channel
    DshMeta -->|session.event / status| Channel

    Channel --> LogSink
    LogSink --> NDJSON
    LogSink --> Journald

    CmdLogs -.->|Tail stream| NDJSON
    CmdLogs -.->|or query| Journald
    CmdStatus -.->|Live state polling / stream| SM
```

---

### Protocol Comparison: SDK JSON-RPC vs. ACP

DeepSeek Harness (`dsh`) offers two programmatic interfaces: `dsh --profile sdk` and `dsh --profile acp`.

| Feature | `dsh --profile sdk` (`@deepseek-ai/dsh-sdk-app`) | `dsh --profile acp` (`@deepseek-ai/dsh-acp-app`) |
| :--- | :--- | :--- |
| **Primary Intent** | Embedding harness runtimes in host applications and programmatic supervisors | Standard Agent Client Protocol (ACP v1) for cross-agent automation |
| **Event Granularity** | Emits full `SessionEvent` objects via `session.event`: token-level thoughts, tool call inputs, tool executions, exit codes, and step metrics | Emits coarse semantic updates via `session/update`; deliberately omits harness-specific cards, thoughts, and granular tool tracing |
| **Agent State Reporting** | Explicit whole-agent lifecycle transitions via `session.status`: `'idle' \| 'running'` | Derived implicitly from prompt completion or stop reasons |
| **Turn Waiting** | Native `session/wait` method awaits complete quiescent turn settlement (including managed descendants) | Client must hold connection open on `session/prompt` until settlement |
| **Workspace Control** | Native `session/working-directory/set` and `session/working-directory/get` | Fixed `cwd` supplied during `session/new` |
| **Fit for Pairflow** | **Optimal**: Directly feeds live thought streams, tool tracking, and step counters into `pairflow bubble logs` and `status` | Acceptable as a generic multi-agent abstraction, but degrades observability |

**Decision**: Standardize on **`dsh --profile sdk`** as the primary native runtime driver for Pairflow. Implement an extensible `AgentChannelPort` so that `acp` or other agent backends can be plugged in without changing the core state machine.

---

## 2. Core Architecture: Headless Bubble Supervisor & Channel Lifecycle

### 2.1 The Bubble Supervisor
Instead of creating a detached tmux session with multiple panes, `pairflow bubble start` launches a background **Bubble Supervisor** process:
1. **Execution Model**:
   - Background daemon process detached via standard Node child process spawning (with PID file and state socket in `.pairflow/bubbles/<bubbleId>/daemon.pid`).
   - Alternatively, can be registered as a systemd user unit: `systemd-run --user --unit=pairflow-<bubbleId> pairflow bubble supervisor --id <bubbleId>`.
2. **Responsibilities**:
   - Manages the lifecycle of the active role's agent child process (`dsh --profile sdk`).
   - Mediates handoffs and round progression.
   - Enforces watchdog policies without terminal scraping.
   - Directs all stdout JSON-RPC frames and stderr logs into structured files and `journald`.

### 2.2 Agent Process Lifecycle: Managed Child vs. Persistent Daemon
Pairflow supports two execution policies:
1. **Turn-based Managed Child (Default)**:
   - When a role becomes active (e.g., Implementer in Round N), the supervisor spawns `dsh --profile sdk` with the workspace `cwd`.
   - Sends `initialize({ cwd, provider, model, ... })`.
   - Sends `session/prompt({ sessionId, contentBlocks })`.
   - Streams events until the agent finishes (via `pairflow agent emit` and subsequent `session/wait` quiescence).
   - Sends `shutdown`, releases resources, and transitions state.
   - *Advantage*: Guarantees a fresh context and zero token leaks between roles.
2. **Persistent Daemon with Session Resumption (`assume_running`)**:
   - The supervisor maintains persistent `dsh` processes for Implementer and Reviewer.
   - Handoffs are dispatched directly via `session/prompt` on the role's persistent session.
   - Between rounds, context can be managed using `session/resume` or fresh `sessionId`s without restarting the process.

---

## 3. JSON-RPC Agent Channel Specification

The new channel replaces [`tmuxDeliveryRuntime.ts`](file:///home/tarjeib/repo/pairflow/src/v11/infrastructure/channel/tmux/tmuxDeliveryRuntime.ts) and [`pane-driver.mjs`](file:///home/tarjeib/repo/pairflow/src/v11/shared/command/agentCommand.ts).

```mermaid
sequenceDiagram
    autonumber
    participant Supervisor as Bubble Supervisor
    participant DSH as dsh --profile sdk (Child Process)
    participant Sink as Log / Journald Sink
    participant State as Bubble State Store

    Supervisor->>DSH: spawn("dsh", ["--profile", "sdk"], { cwd: worktree })
    Supervisor->>DSH: JSON-RPC request: initialize({ cwd, provider, model })
    DSH-->>Supervisor: JSON-RPC response: { serverInfo: { name: "deepseek-harness-sdk-runtime" } }

    Supervisor->>DSH: JSON-RPC request: session/prompt({ sessionId, contentBlocks: [text] })
    DSH-->>Supervisor: JSON-RPC response: { messageId }

    loop Agent Turn Execution
        DSH->>Supervisor: notification: session.status { status: "running" }
        Supervisor->>Sink: write status (RUNNING, step N)
        DSH->>Supervisor: notification: session.event { event: thought / tool_call / tool_result }
        Supervisor->>Sink: write formatted event to NDJSON & journald
        Note over DSH: Agent runs tool: bash "pairflow agent emit --kind pass"
        DSH->>State: emit event recorded in bubble ledger
    end

    DSH->>Supervisor: notification: session.status { status: "idle" }
    Supervisor->>DSH: JSON-RPC request: session/wait({ sessionId })
    DSH-->>Supervisor: JSON-RPC response: {}
    Supervisor->>DSH: JSON-RPC request: shutdown()
    DSH-->>Supervisor: JSON-RPC response: {} (Process exits 0)
    Supervisor->>State: Trigger transition to next role (Reviewer)
```

---

## 4. Logging & Journald Pipeline

### 4.1 Dual-Sink Log Architecture
All agent output, thought streams, tool calls, and lifecycle events are routed through a structured event pipeline:

1. **Local Worktree Log (`.ndjson`)**:
   - Location: `.pairflow/bubbles/<bubbleId>/logs/<role>.ndjson` and `combined.ndjson`.
   - Format: Newline-delimited JSON objects containing:
     ```json
     {
       "timestamp": "2026-10-27T21:40:00.123Z",
       "bubbleId": "3-ingestion-offline-tri-state-doc",
       "role": "implementer",
       "round": 9,
       "step": 84,
       "kind": "thought" | "tool_call" | "tool_result" | "status" | "emit",
       "payload": { ... }
     }
     ```
   - Retained within the bubble worktree and automatically archived upon bubble merge/close.

2. **Systemd Journald Integration**:
   - The supervisor pipes formatted event records to `journald` using `systemd-cat` or direct `/run/systemd/journal/socket` logging.
   - Tagging scheme:
     - `SYSLOG_IDENTIFIER=pairflow-<bubbleId>-<role>`
     - Custom fields: `PAIRFLOW_BUBBLE_ID`, `PAIRFLOW_ROLE`, `PAIRFLOW_ROUND`, `PAIRFLOW_STEP`.
   - Allows users to leverage standard Linux administration tools:
     ```bash
     # View all logs for a specific bubble across all roles
     journalctl -t pairflow-3-ingestion-offline* -f

     # View only implementer logs for round 9
     journalctl -t pairflow-3-ingestion-offline-implementer PAIRFLOW_ROUND=9
     ```

---

## 5. Observability Suite: CLI Commands

### 5.1 `pairflow bubble logs`
A rich CLI log streamer that replaces having to attach to a tmux pane.

**Command Signature**:
```bash
pairflow bubble logs <bubble-id> [options]

Options:
  -f, --follow           Follow stream in real time (tail mode)
  --role <role>          Filter by role: implementer | reviewer | meta_reviewer
  --round <number>       Filter by specific round
  --step <number>        Filter by specific step
  --thoughts             Include model thinking / reasoning blocks (default: true)
  --tools-only           Show only tool calls and command outputs
  --raw                  Output raw NDJSON stream
```

---

### 5.2 `pairflow bubble status --watch`
A dedicated terminal dashboard that provides real-time health and progress metrics without requiring tmux.

---

## 6. Preservation of the Pairflow Core Model

The transition to headless JSON-RPC strictly preserves the core Pairflow operating model:
1. **Role Separation**: `implementer`, `reviewer`, `scouts`, and `meta_reviewer` remain distinct agent identities with dedicated system prompts, briefs, and tool scopes.
2. **Discrete Rounds**: Progresses through Round 1, Round 2, ... with strict round counters and limits defined in `pairflow.toml`.
3. **The `pairflow agent emit` Authority Boundary**: The agent continues to call `pairflow agent emit --kind <pass|human_question|convergence|meta_review_result>` via its bash tool.
4. **Handovers**: Delivered cleanly via `session/prompt` rather than keystrokes.
5. **Convergence & Merge Gates**: Follows existing lifecycle (`bubble approve` -> `bubble commit` -> `bubble merge`).

---

## 7. Dead Code Elimination & Cleanup Roster

| Component / File | Current Role | Disposition |
| :--- | :--- | :--- |
| `pane-driver.mjs` (in `src/v11/shared/command/agentCommand.ts`) | Interim wrapper script to manage ANSI spinners, line wrapping, and keystroke debouncing | **Delete completely** |
| `src/v11/infrastructure/channel/tmux/tmuxPaneReadiness.ts` | Regex scrapers (`isPaneBusyOutput`, `DSH_PANE_BUSY_PATTERNS`) to detect if an agent is thinking | **Delete completely** (Replaced by `session.status`) |
| `src/v11/infrastructure/channel/tmux/tmuxPaneMarkerConfirmation.ts` | Loops that scrape tmux scrollback looking for submitted envelope marker strings | **Delete completely** (Replaced by JSON-RPC `messageId`) |
| `src/v11/infrastructure/channel/tmux/tmuxRetryStuckInput.ts` | Clears stuck input lines in tmux panes | **Delete completely** |
| `src/v11/infrastructure/channel/tmux/tmuxDeliveryRuntime.ts` | Buffer chunking, `startupPasteSettleMs`, paste delay loops | **Deprecate / decouple** behind legacy adapter |
| `src/v11/infrastructure/channel/tmux/tmuxManagerSessionLayout.ts` | Complex pane splitting, layout calculations, and pane index tracking | **Delete completely** for headless mode |
| Watchdog self-termination guards in `src/v11/infrastructure/channel/tmux/tmuxManagerRuntime.ts` | Workarounds to stop watchdog in pane 0 from killing its own tmux session | **Obsoleted** (Supervisor runs out-of-process) |

---

## 8. Implementation Roadmap

### Phase 1: Direct Agent Channel (`DshSdkChannel`)
- [ ] Implement `JsonRpcStdioClient` in `src/v11/infrastructure/channel/jsonrpc/`.
- [ ] Implement `DshSdkChannel` implementing `AgentChannelPort`:
  - Spawns `dsh --profile sdk` child process.
  - Handles `initialize`, `session/prompt`, `session/wait`, `shutdown`.
  - Captures `session.event` and `session.status`.
- [ ] Add unit tests verifying prompt dispatch, status tracking, and error recovery.

### Phase 2: Logging & Journald Pipeline
- [ ] Implement `BubbleLogPipeline` in `src/v11/infrastructure/logging/`:
  - Writes structured `.pairflow/bubbles/<id>/logs/<role>.ndjson`.
  - Routes formatted log events to `journald` via `systemd-cat` (with graceful fallback to file-only if `journald` is unavailable).
- [ ] Verify journal output formatting and custom tag identifiers.

### Phase 3: Headless Bubble Supervisor
- [ ] Create `BubbleSupervisor` orchestrator replacing tmux session managers.
- [ ] Wire role transitions (Implementer $\rightarrow$ Reviewer $\rightarrow$ Implementer) using `DshSdkChannel`.
- [ ] Adapt watchdog to monitor supervisor heartbeats rather than terminal pane activity.

### Phase 4: Observability CLI Commands
- [ ] Implement `pairflow bubble logs`:
  - Flag parsing (`-f`, `--role`, `--round`, `--tools-only`).
  - Terminal formatting with color-coded thoughts, tool executions, and emits.
- [ ] Enhance `pairflow bubble status --watch`:
  - Real-time ANSI dashboard showing step count, elapsed time, watchdog timer, and recent actions.

### Phase 5: Cleanup & Deprecation
- [ ] Remove `pane-driver.mjs` and unused tmux scraping utilities.
- [ ] Decouple tmux delivery behind a legacy feature flag (`--channel tmux`).
- [ ] Verify full CI test suite: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm fitness:check:ci`.
