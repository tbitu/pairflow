---
plan_id: headless-agent-daemon-and-handover-orchestrator-v2
created_on: 2026-10-28
plan_status: active
status: open
---

# Architecture Plan: Headless Agent Daemon, Turn Orchestrator & Role Handover Engine (v2)

## 1. Executive Summary & Problem Statement

In the initial implementation of the headless architecture on `feat/deepseek-harness` ([`headless-agent-daemon-and-observability-plan-v1.md`](file:///home/tarjeib/repo/pairflow/plans/headless-agent-daemon-and-observability-plan-v1.md)), the foundational transport layer was established:
- Stdio JSON-RPC IPC with DeepSeek Harness (`DshSdkChannel` implementing `AgentChannelPort`).
- Structured NDJSON and `journald` logging pipeline (`BubbleLogPipeline`).
- Observability CLI commands (`pairflow bubble logs -f` and `pairflow bubble status --watch`).

However, the **Bubble Supervisor** (`src/v11/application/supervisor/bubbleSupervisor.ts`) was implemented as a rudimentary skeleton that does not implement Pairflow's turn loop or respect its deterministic handover mechanics. Specifically:
1. `supervisor.start()` connects to the channel and heartbeats, but **never dispatches Round 1**.
2. When a turn finishes (`channel.wait()` quiescence), the supervisor does not check if the agent ran `pairflow agent emit`.
3. If an agent goes idle without emitting (premature quiescence), the supervisor terminates or hangs rather than issuing protocol nudges.
4. If `pairflow agent emit` is rejected (e.g., finding syntax error, missing ref, git dirty status), the supervisor does not feed the rejection back into the session for the single-retry policy.
5. The supervisor does not inspect the rotated `executionContext` (`handoff_id`, `execution_id`) and does not compose the next role's startup or resume brief.
6. `pairflow bubble start` does not detach the supervisor as a background daemon process.

This plan specifies **v2**: the complete Turn Orchestration State Machine, Turn Settlement & Emit Inspector, and Background Daemon lifecycle that preserves 100% of Pairflow's strict deterministic handover invariants.

---

## 2. Invariants & Mechanics of Pairflow Role Switching

Any headless turn orchestrator must strictly enforce the following rules established in `pairflow agent emit`:

1. **Authority & Token Rotation**:
   - `handoff_id` rotates on every state mutation: `${activeRole}:${bubbleId}:round:${round}:attempt:${attempt}`.
   - `execution_id` is a distinct SHA-256 hash token: `exec_<24_hex_chars>`. Deriving `execution_id` from `handoff_id` is forbidden (`ACTOR_EMIT_FORBIDDEN_EXECUTION_ID_DERIVATION`).
   - State fingerprint matches loaded snapshot (`loaded_state.fingerprint`).
2. **Role-to-Kind & Intent Locking**:
   - Implementer: `pass` (with `intent=task`), `human_question`. No `--finding` flags allowed.
   - Reviewer: `pass` (with `intent=fix_request` and `--finding`, or `intent=review` and `--no-findings`), `convergence`, `human_question`. Post-gate (`round >= severity_gate_round`), clean/advisory outcomes must use `--kind convergence`.
   - Meta-Reviewer: `meta_review_result` only.
3. **Findings & Parity Guards**:
   - Findings CLI syntax: `<P0|P1|P2|P3:Title[|ref1,ref2]>`.
   - Convergence findings: P2/P3 severities only.
   - Summary vs findings contradiction guard (`CONVERGED_SUMMARY_FINDINGS_CONTRADICTION`).
   - Meta-review findings parity: `findings_digest_sha256` matching SHA256 of `artifacts/<findings>.json` on disk, and `findings_count === open_total`.
   - Meta-review approve split triplet: claimed open total, blocking open total (`0`), advisory open total.
4. **Git Fingerprints & Evidence Logs**:
   - Validation evidence checks `headSha` (`git rev-parse HEAD`) and `gitStatusHash` (SHA256 of `git status --short`).
   - Configured commands (`lint`, `test`, `typecheck`) must pass with exit 0.
   - Evidence logs under `.pairflow/evidence/*.log` must physically exist and reside strictly within the worktree.
   - Docs-only runtime skip guard (`DOCS_ONLY_SKIP_LOG_REF_CONFLICT`).
5. **Self-Teaching Retry Mechanism**:
   - Rejections logged to `.pairflow/bubbles/<id>/emit-history.ndjson`.
   - Error output includes mapped `Fix: <action>` from `emitFailureFixTable`.
   - Agent is permitted a single corrected retry.

---

## 3. Architecture Specification

```mermaid
flowchart TD
    subgraph CLI ["CLI Interface"]
        Start["pairflow bubble start"]
        Logs["pairflow bubble logs -f"]
        Status["pairflow bubble status --watch"]
    end

    subgraph Daemon ["Supervisor Daemon Process (Background)"]
        SM["Turn Orchestrator State Machine"]
        Composer["Role Prompt Composer"]
        Inspector["Turn Settlement Inspector"]
        Channel["DshSdkChannel"]
        Sink["BubbleLogPipeline"]
    end

    subgraph Storage ["Ledger & Filesystem"]
        State["state.json"]
        Transcript["transcript.ndjson"]
        EmitLog["emit-history.ndjson"]
    end

    subgraph Agent ["DSH Runtime"]
        DSHChild["dsh --profile sdk"]
    end

    Start -->|Detached spawn| Daemon
    Logs -.->|Tail| Sink
    Status -.->|Inspect| State

    SM --> Composer
    Composer -->|Turn prompt| Channel
    Channel -->|JSON-RPC session/prompt| DSHChild
    DSHChild -->|Invokes pairflow agent emit| State
    DSHChild -->|Appends| Transcript
    DSHChild -->|Logs attempt| EmitLog
    DSHChild -->|session.event / status| Channel

    Channel --> Sink
    Channel --> Inspector
    Inspector -->|Inspect state & emit ledger| Storage
    Inspector -->|Advance role or nudge| SM
```

### 3.1 The Turn Settlement & Emit Inspector (`TurnSettlementInspector`)
Located in `src/v11/application/supervisor/turnSettlementInspector.ts`.

Upon `channel.wait(sessionId)` settlement, the inspector reads:
1. `state.json` (to check if `execution_context` rotated and what the active state/role is).
2. `emit-history.ndjson` (to inspect emit attempts logged during this turn).
3. `transcript.ndjson` (to read the last appended protocol envelope).

Outcomes:
- **`EMIT_SUCCESS`**: `state.json` transitioned.
  - If `READY_FOR_HUMAN_APPROVAL`: Bubble converged. Halt loop.
  - If `WAITING_HUMAN`: Agent asked a question. Pause loop.
  - If `RUNNING` with new role: Advance orchestrator to compose prompt for new role.
- **`EMIT_REJECTED`**: Last emit in `emit-history.ndjson` failed with status `rejected`.
  - Supervisor sends feedback prompt into active session:
    `"Your emit attempt was rejected: <error_reason>. Fix: <fix>. Please correct the parameters and retry pairflow agent emit now."`
  - Awaits retry settlement.
- **`PREMATURE_QUIESCENCE`**: Turn settled without any emit attempt in `emit-history.ndjson` and state did not rotate.
  - Supervisor sends mandatory protocol directive into active session:
    `"You became idle without running pairflow agent emit. Protocol requires executing pairflow agent emit as the mandatory final step. Authority: --handoff-id <handoffId> --execution-id <executionId> ..."`
  - Awaits settlement. If agent fails to emit after 2 nudges, marks turn failed.

### 3.2 Autonomous Turn Orchestrator Loop (`BubbleSupervisor`)
Located in `src/v11/application/supervisor/bubbleSupervisor.ts`.

```typescript
async runLoop(): Promise<void> {
  while (this.isRunning && !this.isStopped) {
    const state = await this.readCurrentState();
    if (state.current_state === "READY_FOR_HUMAN_APPROVAL" || state.current_state === "WAITING_HUMAN") {
      break;
    }

    const { active_role, round } = state.execution_context;
    const promptText = await this.composeTurnPrompt(state);
    const sessionId = `session-${active_role}-r${round}`;

    await this.channel.prompt({ sessionId, text: promptText });
    await this.channel.wait(sessionId);

    const outcome = await this.settlementInspector.inspectTurnOutcome({
      bubbleId: this.bubbleId,
      worktreePath: this.worktreePath,
      expectedRole: active_role,
      expectedRound: round
    });

    if (outcome.kind === "PREMATURE_QUIESCENCE") {
      await this.handlePrematureQuiescence(sessionId, state);
    } else if (outcome.kind === "EMIT_REJECTED") {
      await this.handleRejectedEmit(sessionId, outcome);
    } else if (outcome.kind === "EMIT_SUCCESS") {
      await this.logPipeline.append({
        kind: "lifecycle",
        message: `Role ${active_role} completed turn with ${outcome.envelope.type}`
      });
    }
  }
}
```

### 3.3 Prompt Composition Integration
Supervisor loads:
- **Round 1 Implementer**: `composeRolePrompt` with `phase: "startup"`, `taskArtifactPath`, `pairflowCommandProfile`.
- **Reviewer**: `composeRolePrompt` with `phase: "startup"`, `policySnapshotPathAbs`, `reviewerTestDirectiveLine`, `reviewerBriefText`, `reviewerFocus`, and pass summary from prior implementer envelope.
- **Implementer (Round > 1)**: `startCommandResumeKickoffMessageBuilders` with reviewer findings list, reviewer verdict, and rotated authority tokens.

### 3.4 Process Detachment (`pairflow bubble start`)
In `src/cli/commands/bubble/startCliRunner.ts`:
- Spawns background daemon:
  `child_process.spawn(process.execPath, [cliPath, "bubble", "supervisor", "--id", bubbleId], { detached: true, stdio: "ignore" })`.
- Unrefs child process so CLI command returns immediately to user shell.
- Writes PID file `.pairflow/bubbles/<id>/supervisor.pid`.

---

## 4. Implementation Steps & Validation

1. **Step 1: Turn Settlement Inspector (`TurnSettlementInspector`)**:
   - Reads `state.json`, `transcript.ndjson`, `emit-history.ndjson`.
   - Classifies turn results and extracts rejected emit guidance.
   - Comprehensive unit test suite in `tests/v11/application/supervisor/turnSettlementInspector.test.ts`.

2. **Step 2: Autonomous Turn Orchestrator (`BubbleSupervisor`)**:
   - Implement `runLoop()`, prompt composition, nudge and retry dispatching.
   - Wire state machine transitions.
   - Unit tests covering multi-round simulated handoffs in `tests/v11/application/supervisor/bubbleSupervisor.test.ts`.

3. **Step 3: CLI Daemon Spawning**:
   - Implement `pairflow bubble supervisor --id <id>` CLI command.
   - Update `startCliRunner.ts` to spawn detached daemon and return cleanly.
   - Implement `pairflow bubble stop <id>` to gracefully stop the supervisor.

4. **Step 4: Quality & Verification Bridges**:
   - `pnpm v3:typecheck`
   - `pnpm v3:lint`
   - `pnpm v3:test`
   - `pnpm fitness:check:ci`
