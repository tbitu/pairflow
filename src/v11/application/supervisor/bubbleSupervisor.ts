import { join } from "node:path";

import type { AgentRole, BubbleAgentsConfig } from "../../../contracts/kernel/agentIdentity.js";
import type {
  AgentChannelEventEnvelope,
  AgentChannelPort,
  AgentChannelStatusEnvelope
} from "../../ports/agentChannel.js";
import type { BubbleLogPipelinePort } from "../../ports/bubbleLogging.js";
import type { ReadStateSnapshotPort, WriteStateSnapshotPort } from "../../ports/stateSnapshots.js";
import type { AppendProtocolEnvelopePort, ReadTranscriptEnvelopesPort } from "../../ports/transcript.js";
import type { EmitBubbleNotificationPort } from "../../ports/notifications.js";
import type { BubbleConfig } from "../../shared/config/bubbleConfigTypes.js";
import type { DshModelSelection } from "../../shared/command/agentCommand.js";
import { executeSupervisorEscalationMutation } from "./mutation/supervisorEscalationMutation.js";

const fallbackReadTranscriptEnvelopes: ReadTranscriptEnvelopesPort = () => Promise.resolve([]);
import {
  TurnSettlementInspector,
  type TurnOutcome
} from "./turnSettlementInspector.js";
import {
  classifyAgentEventKind,
  cleanupSupervisorPidFile,
  writeSupervisorHeartbeatFile,
  writeSupervisorPidFile
} from "./supervisorProcessUtils.js";
import {
  nudgePrematureQuiescence,
  retryRejectedEmit
} from "./turnRecoveryHandler.js";
import {
  BubbleSupervisorError,
  resolveSupervisorRoleModel,
  type BubbleSupervisorHeartbeat,
  type BubbleSupervisorOptions
} from "./bubbleSupervisorTypes.js";
import {
  executeSupervisorLoopStep,
  type SupervisorLoopStepContext
} from "./bubbleSupervisorLoop.js";

export {
  BubbleSupervisorError,
  type BubbleSupervisorHeartbeat,
  type BubbleSupervisorOptions
};

export class BubbleSupervisor {
  readonly bubbleId: string;
  readonly worktreePath: string;
  readonly repoPath: string;
  private readonly provider: string;
  private readonly model: string;
  private readonly patchFilePath?: string | undefined;
  private readonly agentsConfig?: BubbleAgentsConfig | undefined;
  private readonly roleModels?: Partial<Record<AgentRole, string>> | undefined;
  private readonly bubbleConfig?: BubbleConfig | undefined;

  private channel: AgentChannelPort;
  private logPipeline: BubbleLogPipelinePort;
  private settlementInspector: TurnSettlementInspector;
  private readStateSnapshot: ReadStateSnapshotPort;
  private readTranscriptEnvelopes: ReadTranscriptEnvelopesPort;
  private writeStateSnapshot?: WriteStateSnapshotPort | undefined;
  private appendProtocolEnvelope?: AppendProtocolEnvelopePort | undefined;
  private emitNotification?: EmitBubbleNotificationPort | undefined;

  private currentRole: AgentRole = "implementer";
  private currentRound = 1;
  private currentStep = 0;
  private isRunning = false;
  private isStopped = false;

  private unsubscribeEvents: (() => void) | null = null;
  private unsubscribeStatus: (() => void) | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(bubbleId: string, options: BubbleSupervisorOptions) {
    this.bubbleId = bubbleId;
    this.worktreePath = options.worktreePath;
    this.repoPath = options.repoPath ?? options.worktreePath;
    this.provider = options.provider ?? "deepseek-official";
    this.model = options.model ?? "deepseek-flash";
    this.patchFilePath = options.patchFilePath;
    this.agentsConfig = options.agentsConfig;
    this.roleModels = options.roleModels;
    this.channel = options.channel;
    this.logPipeline = options.logPipeline;
    this.readStateSnapshot =
      options.readStateSnapshot
      ?? (() => {
        throw new BubbleSupervisorError(
          `READ_STATE_PORT_REQUIRED: readStateSnapshot port was not provided. context: bubble_id=${bubbleId}`
        );
      });
    this.readTranscriptEnvelopes =
      options.readTranscriptEnvelopes ?? fallbackReadTranscriptEnvelopes;
    this.writeStateSnapshot = options.writeStateSnapshot;
    this.appendProtocolEnvelope = options.appendProtocolEnvelope;
    this.emitNotification = options.emitNotification;
    this.bubbleConfig = options.bubbleConfig;
    this.settlementInspector =
      options.settlementInspector
      ?? new TurnSettlementInspector({
        readStateSnapshot: this.readStateSnapshot,
        readTranscriptEnvelopes: this.readTranscriptEnvelopes
      });
  }

  async start(): Promise<void> {
    if (this.isRunning) {
      return;
    }
    this.isRunning = true;
    this.isStopped = false;

    await writeSupervisorPidFile(this.repoPath, this.bubbleId);

    this.unsubscribeEvents = this.channel.onEvent((envelope: AgentChannelEventEnvelope) => {
      this.currentStep++;
      void this.logPipeline.append({
        bubbleId: this.bubbleId,
        role: this.currentRole,
        round: this.currentRound,
        step: this.currentStep,
        kind: classifyAgentEventKind(envelope.event),
        payload: envelope.event
      });
    });

    this.unsubscribeStatus = this.channel.onStatus((envelope: AgentChannelStatusEnvelope) => {
      void this.logPipeline.append({
        bubbleId: this.bubbleId,
        role: this.currentRole,
        round: this.currentRound,
        step: this.currentStep,
        kind: "status",
        payload: { status: envelope.status }
      });
      void this.writeHeartbeat();
    });

    const initialSelection = this.resolveModelForRole(this.currentRole);
    await this.channel.initialize({
      cwd: this.worktreePath,
      provider: initialSelection.provider,
      model: initialSelection.model
    });

    await this.logPipeline.append({
      bubbleId: this.bubbleId,
      role: this.currentRole,
      round: this.currentRound,
      kind: "lifecycle",
      message: `Supervisor initialized channel for bubble ${this.bubbleId}`
    });

    this.heartbeatTimer = setInterval(() => {
      void this.writeHeartbeat();
    }, 2000);
    await this.writeHeartbeat();
  }

  /**
   * Run the continuous turn loop across roles until convergence, waiting on human, or cancelled.
   */
  async runLoop(): Promise<TurnOutcome | undefined> {
    if (this.isStopped) {
      throw new BubbleSupervisorError(
        `SUPERVISOR_STOPPED: Supervisor is stopped. context: bubbleId=${this.bubbleId}`
      );
    }

    const statePath = join(
      this.repoPath,
      ".pairflow",
      "bubbles",
      this.bubbleId,
      "state.json"
    );
    const transcriptPath = join(
      this.repoPath,
      ".pairflow",
      "bubbles",
      this.bubbleId,
      "transcript.ndjson"
    );

    const stepContext: SupervisorLoopStepContext = {
      bubbleId: this.bubbleId,
      repoPath: this.repoPath,
      worktreePath: this.worktreePath,
      statePath,
      transcriptPath,
      currentRole: this.currentRole,
      currentRound: this.currentRound,
      readStateSnapshot: this.readStateSnapshot,
      readTranscriptEnvelopes: this.readTranscriptEnvelopes,
      logPipeline: this.logPipeline,
      runTurnWithRetries: (input) => this.runTurnWithRetries(input),
      onContextSwitched: async (role, round) => {
        this.currentRole = role;
        this.currentRound = round;
        await this.writeHeartbeat();
      },
      escalateToWaitingHuman: async (input) => {
        await this.escalateToWaitingHuman(input);
      }
    };

    let lastOutcome: TurnOutcome | undefined;

    while (this.isRunning && !this.isStopped) {
      const step = await executeSupervisorLoopStep(stepContext, lastOutcome);
      if (step.action === "terminal" || step.action === "halt") {
        return step.outcome;
      }
      if (step.action === "wait_kickoff") {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      lastOutcome = step.outcome;
    }

    return lastOutcome;
  }

  private async runTurnWithRetries(input: {
    activeRole: AgentRole;
    round: number;
    handoffId: string;
    executionId: string;
    promptText: string;
  }): Promise<TurnOutcome> {
    const sessionId = `pairflow-${input.handoffId.replace(/[:]/g, "-")}`;
    const turnStartedAt = new Date().toISOString();
    const modelSelection = this.resolveModelForRole(input.activeRole);

    let lastError: Error | null = null;
    const maxAttempts = 2;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.channel.initialize({
          cwd: this.worktreePath,
          provider: modelSelection.provider,
          model: modelSelection.model
        });

        await this.logPipeline.append({
          bubbleId: this.bubbleId,
          role: input.activeRole,
          round: input.round,
          kind: "lifecycle",
          message: attempt === 1
            ? `Supervisor dispatching turn to ${input.activeRole} (round ${input.round}, model=${modelSelection.label}, handoffId=${input.handoffId})`
            : `Supervisor retrying turn to ${input.activeRole} after process/channel error (attempt ${attempt}/${maxAttempts})`
        });

        await this.channel.prompt({
          sessionId,
          text: input.promptText
        });
        await this.channel.wait(sessionId);
        lastError = null;
        break;
      } catch (err: unknown) {
        lastError = err instanceof Error ? err : new Error(String(err));
        await this.logPipeline.append({
          bubbleId: this.bubbleId,
          role: input.activeRole,
          round: input.round,
          kind: "error",
          message: `Supervisor turn attempt ${attempt}/${maxAttempts} for role ${input.activeRole} failed: ${lastError.message}`
        });

        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
      }
    }

    if (lastError !== null) {
      return {
        kind: "TURN_ERROR",
        errorReason: lastError.message,
        expectedRole: input.activeRole,
        expectedRound: input.round,
        handoffId: input.handoffId,
        executionId: input.executionId
      };
    }

    let outcome = await this.settlementInspector.inspectTurnOutcome({
      bubbleId: this.bubbleId,
      worktreePath: this.worktreePath,
      repoPath: this.repoPath,
      expectedRole: input.activeRole,
      expectedRound: input.round,
      handoffId: input.handoffId,
      executionId: input.executionId,
      turnStartedAt
    });

    if (outcome.kind === "PREMATURE_QUIESCENCE") {
      outcome = await nudgePrematureQuiescence({
        bubbleId: this.bubbleId,
        worktreePath: this.worktreePath,
        repoPath: this.repoPath,
        sessionId,
        activeRole: input.activeRole,
        round: input.round,
        handoffId: input.handoffId,
        executionId: input.executionId,
        turnStartedAt,
        channel: this.channel,
        logPipeline: this.logPipeline,
        settlementInspector: this.settlementInspector,
        initialOutcome: outcome
      });
    }

    if (outcome.kind === "EMIT_REJECTED") {
      outcome = await retryRejectedEmit({
        bubbleId: this.bubbleId,
        worktreePath: this.worktreePath,
        repoPath: this.repoPath,
        sessionId,
        activeRole: input.activeRole,
        round: input.round,
        handoffId: input.handoffId,
        executionId: input.executionId,
        turnStartedAt,
        channel: this.channel,
        logPipeline: this.logPipeline,
        settlementInspector: this.settlementInspector,
        rejection: outcome
      });
    }

    return outcome;
  }

  async runTurn(input: {
    role: string;
    round: number;
    promptText: string;
    sessionId?: string | undefined;
  }): Promise<void> {
    if (this.isStopped) {
      throw new BubbleSupervisorError(
        `SUPERVISOR_STOPPED: Supervisor is stopped. context: bubbleId=${this.bubbleId}`
      );
    }

    this.currentRole = input.role as AgentRole;
    this.currentRound = input.round;
    const sessionId = input.sessionId ?? `pairflow-${input.role}-r${input.round}`;
    const modelSelection = this.resolveModelForRole(this.currentRole);

    await this.channel.initialize({
      cwd: this.worktreePath,
      provider: modelSelection.provider,
      model: modelSelection.model
    });

    await this.logPipeline.append({
      bubbleId: this.bubbleId,
      role: this.currentRole,
      round: this.currentRound,
      kind: "lifecycle",
      message: `Dispatching turn to role ${this.currentRole} (round ${this.currentRound}, model=${modelSelection.label})`
    });

    await this.writeHeartbeat();

    await this.channel.prompt({
      sessionId,
      text: input.promptText
    });

    await this.channel.wait(sessionId);

    await this.logPipeline.append({
      bubbleId: this.bubbleId,
      role: this.currentRole,
      round: this.currentRound,
      kind: "lifecycle",
      message: `Turn completed for role ${this.currentRole}`
    });

    await this.writeHeartbeat();
  }

  async stop(): Promise<void> {
    if (this.isStopped) {
      return;
    }
    this.isStopped = true;
    this.isRunning = false;

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    if (this.unsubscribeEvents) {
      this.unsubscribeEvents();
      this.unsubscribeEvents = null;
    }

    if (this.unsubscribeStatus) {
      this.unsubscribeStatus();
      this.unsubscribeStatus = null;
    }

    try {
      await this.channel.shutdown();
    } catch {
      // Ignored during stop
    }

    try {
      await this.logPipeline.close();
    } catch {
      // Ignored
    }

    try {
      await this.writeHeartbeat();
    } catch {
      // Ignored
    }

    try {
      await cleanupSupervisorPidFile(this.repoPath, this.bubbleId);
    } catch {
      // Ignored
    }
  }

  get state(): {
    role: string;
    round: number;
    step: number;
    isRunning: boolean;
  } {
    return {
      role: this.currentRole,
      round: this.currentRound,
      step: this.currentStep,
      isRunning: this.isRunning
    };
  }

  async escalateToWaitingHuman(input: {
    reason: string;
    role: AgentRole;
    round: number;
    outcome?: TurnOutcome | undefined;
  }): Promise<void> {
    await executeSupervisorEscalationMutation({
      bubbleId: this.bubbleId,
      repoPath: this.repoPath,
      role: input.role,
      round: input.round,
      reason: input.reason,
      bubbleConfig: this.bubbleConfig,
      readStateSnapshot: this.readStateSnapshot,
      writeStateSnapshot: this.writeStateSnapshot,
      appendProtocolEnvelope: this.appendProtocolEnvelope,
      emitNotification: this.emitNotification,
      logPipeline: this.logPipeline
    });
  }

  private resolveModelForRole(role: AgentRole): DshModelSelection {
    return resolveSupervisorRoleModel({
      role,
      fallbackModel: this.model,
      agentsConfig: this.agentsConfig,
      roleModels: this.roleModels
    });
  }

  private async writeHeartbeat(): Promise<void> {
    await writeSupervisorHeartbeatFile(this.repoPath, {
      timestamp: new Date().toISOString(),
      bubbleId: this.bubbleId,
      role: this.currentRole,
      round: this.currentRound,
      step: this.currentStep,
      status: this.isStopped ? "stopped" : this.isRunning ? "running" : "idle",
      model: this.resolveModelForRole(this.currentRole).label
    });
  }
}
