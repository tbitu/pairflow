# Agent Runtime Profiles

Pairflow standardizes on **DeepSeek Harness (`dsh`)** as the unified coding agent harness for bubble role agents (`implementer`, `reviewer`, `meta_reviewer`). The supported agent set is declared in `src/contracts/kernel/agentIdentity.ts` (`agentNames = ["dsh"] as const`), and agent runtime behaviors are registered in `src/v11/shared/agent/agentRuntimeProfiles.ts`.

## Supported Agent: DeepSeek Harness (`dsh`)

`dsh` unifies both cloud and local model execution:
- **Cloud Models**: `deepseek-flash`, `deepseek-official/deepseek-flash` using `DEEPSEEK_API_KEY`.
- **Local Models**: Local LLM Studio / Ollama instances (`lmstudio/*`, `local/*`) routed via OpenAI-compatible endpoints (`http://127.0.0.1:1235/v1`) using Cordis patch YAML overlays.

## Dual-Channel Architecture

1. **Headless Channel (Default)**:
   - Driven out-of-process by `BubbleSupervisor` and `DshSdkChannel`.
   - Spawns `dsh --profile sdk` and communicates over stdio using newline-delimited JSON-RPC 2.0 (`initialize`, `session/prompt`, `session/wait`, `shutdown`).
   - Streams granular events (`session.event`) and state changes (`session.status`) directly to `.pairflow/bubbles/<id>/logs/<role>.ndjson` and system `journald` (`systemd-cat`).
   - Eliminates terminal emulator distortions, scrollback line wrapping, and regex pane scraping.

2. **Tmux Channel (Legacy / Opt-in via `--channel tmux` or `--attach`)**:
   - Spawns in dedicated tmux panes when interactive multiplexing is specifically requested.
   - Uses the `dsh` runtime profile registered in `agentRuntimeProfiles.ts`.

## Profile Fields (`dsh`)

| Field | `dsh` Value | Description |
| --- | --- | --- |
| `name` | `"dsh"` | Canonical agent identifier in `agentNames`. |
| `startupPromptDelivery` | `"cli_arg"` | Startup prompts / instructions passed via `--prompt` CLI argument. |
| `minimalPastedGuidance` | `true` | Concise, single-line action text to prevent input buffer overflow. |
| `postEmitInterruption` | `"dsh_double_escape"` | Double Escape key sequence to halt turn after `pairflow agent emit`. |
| `trustPromptHandling` | `"dsh"` | Automatically accepts folder trust or bypass permissions prompts. |
| `paneBusyPatterns` | `DSH_PANE_BUSY_PATTERNS` | Matches braille spinners, `working · <sec>`, `esc interrupt`, etc. |
| `readiness` | `"dsh"` | Screen inspection detecting input prompt lines (`>`, `❯`, bottom input bar). |
| `planWatchBackend` | `"dsh"` | Headless execution runner for plan watch tasks. |
| `supportsConcurrentPanes` | `true` | Supports independent concurrent role execution without machine-wide session locks. |

## Input Delivery Contract

- **Standing Instructions (Role Context)**: Delivered once per role activation via file-based role instruction artifacts (`role-<role>.md`) in the bubble workspace.
- **Work Guidance (Task/Run Context)**: Delivered once per role activation via kickoff prompt or JSON-RPC `session/prompt`.
- **Watchdog Recovery**: Delivered only when an agent is confirmed idle after timeout criteria; never appended during active turn execution.
