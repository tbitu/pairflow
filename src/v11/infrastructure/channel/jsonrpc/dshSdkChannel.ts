import type { Readable, Writable } from "node:stream";

import type {
  AgentChannelContentBlock,
  AgentChannelEventEnvelope,
  AgentChannelInitConfig,
  AgentChannelInitResult,
  AgentChannelPort,
  AgentChannelPromptInput,
  AgentChannelPromptResult,
  AgentChannelShutdownOptions,
  AgentChannelStatus,
  AgentChannelStatusEnvelope,
  AgentChannelWaitOptions
} from "../../../ports/agentChannel.js";
import type {
  ProcessSpawnChild,
  ProcessSpawnPipeChild,
  ProcessSpawnPort
} from "../../../ports/processSpawn.js";
import { nodeProcessSpawn } from "../../executor/process/nodeProcessSpawn.js";
import {
  JsonRpcStdioClient,
  type JsonRpcStdioClientOptions
} from "./jsonRpcStdioClient.js";

export class DshSdkChannelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DshSdkChannelError";
  }
}

export interface DshSdkChannelOptions {
  dshPath?: string | undefined;
  patchFilePath?: string | undefined;
  extraArgs?: readonly string[] | undefined;
  processSpawn?: ProcessSpawnPort | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  defaultRequestTimeoutMs?: number | undefined;
  defaultWaitTimeoutMs?: number | undefined;
  defaultIdleTimeoutMs?: number | undefined;
  onStderr?: ((data: string) => void) | undefined;
  rpcClientOptions?: JsonRpcStdioClientOptions | undefined;
}

export class DshSdkChannel implements AgentChannelPort {
  private readonly dshPath: string;
  private readonly patchFilePath?: string | undefined;
  private readonly extraArgs: readonly string[];
  private readonly processSpawn: ProcessSpawnPort;
  private readonly env?: NodeJS.ProcessEnv | undefined;
  private readonly defaultRequestTimeoutMs: number;
  private readonly defaultWaitTimeoutMs: number;
  private readonly defaultIdleTimeoutMs: number;
  private readonly onStderr?: ((data: string) => void) | undefined;
  private readonly rpcClientOptions?: JsonRpcStdioClientOptions | undefined;

  private childProcess: ProcessSpawnChild | null = null;
  private rpcClient: JsonRpcStdioClient | null = null;
  private isInitialized = false;
  private isClosed = false;
  private processExited = false;
  private lastExitCode: number | null = null;
  private readonly recentStderr: string[] = [];
  private lastActivityAt = Date.now();

  private readonly sessionStatuses = new Map<string, "idle" | "running">();
  private readonly eventListeners = new Set<(envelope: AgentChannelEventEnvelope) => void>();
  private readonly statusListeners = new Set<(envelope: AgentChannelStatusEnvelope) => void>();

  constructor(options: DshSdkChannelOptions = {}) {
    this.dshPath = options.dshPath ?? "dsh";
    this.patchFilePath = options.patchFilePath;
    this.extraArgs = options.extraArgs ?? [];
    this.processSpawn = options.processSpawn ?? nodeProcessSpawn;
    this.env = options.env;
    this.defaultRequestTimeoutMs = options.defaultRequestTimeoutMs ?? 60_000;
    this.defaultWaitTimeoutMs = options.defaultWaitTimeoutMs ?? 0;
    this.defaultIdleTimeoutMs = options.defaultIdleTimeoutMs ?? 1_800_000;
    this.onStderr = options.onStderr;
    this.rpcClientOptions = options.rpcClientOptions;
  }

  async initialize(config: AgentChannelInitConfig): Promise<AgentChannelInitResult> {
    if (this.isClosed && !this.processExited) {
      throw new DshSdkChannelError(
        "DSH_CHANNEL_ALREADY_CLOSED: Cannot initialize closed DshSdkChannel. context: channel=dsh"
      );
    }
    if (this.isInitialized && this.rpcClient && this.rpcClient.isRunning && !this.processExited) {
      return this.sendInitializeRequest(this.rpcClient, config);
    }

    if (this.processExited || (this.rpcClient && !this.rpcClient.isRunning)) {
      this.cleanupChildOnly();
      this.isClosed = false;
      this.processExited = false;
      this.lastExitCode = null;
      this.isInitialized = false;
    }

    const child = this.spawnChildProcess(config.cwd);
    const client = this.attachRpcClient(child);

    try {
      const result = await this.sendInitializeRequest(client, config);
      this.isInitialized = true;
      return result;
    } catch (err) {
      this.cleanup();
      throw err;
    }
  }

  private buildInitializeParams(config: AgentChannelInitConfig): Record<string, unknown> {
    const initParams: Record<string, unknown> = {
      cwd: config.cwd,
      provider: config.provider ?? "deepseek-official",
      model: config.model ?? "deepseek-flash"
    };
    if (config.reasoningEffort !== undefined) {
      initParams.reasoningEffort = config.reasoningEffort;
    }
    if (config.maxTokens !== undefined) {
      initParams.maxTokens = config.maxTokens;
    }
    return initParams;
  }

  private async sendInitializeRequest(
    client: JsonRpcStdioClient,
    config: AgentChannelInitConfig
  ): Promise<AgentChannelInitResult> {
    const initParams = this.buildInitializeParams(config);
    const response = await client.request<{
      serverInfo: { name: string; version: string };
    }>("initialize", initParams);
    return {
      serverInfo: {
        name: response?.serverInfo?.name ?? "deepseek-harness-sdk-runtime",
        version: response?.serverInfo?.version ?? "0.0.0"
      }
    };
  }

  private spawnChildProcess(cwd: string): ProcessSpawnPipeChild {
    const patchArgs = this.patchFilePath?.trim() ? ["--patch", this.patchFilePath.trim()] : [];
    const args = ["--profile", "sdk", ...patchArgs, ...this.extraArgs];

    const existingNodeOptions = this.env?.NODE_OPTIONS ?? process.env.NODE_OPTIONS ?? "";
    const nodeOptions = existingNodeOptions.includes("--max-old-space-size")
      ? existingNodeOptions
      : `${existingNodeOptions} --max-old-space-size=8192`.trim();

    const child = this.processSpawn(this.dshPath, args, {
      cwd,
      env: {
        ...process.env,
        ...this.env,
        NODE_OPTIONS: nodeOptions,
        DSH_PERMISSION_MODE: this.env?.DSH_PERMISSION_MODE ?? "danger-full-access",
        LMSTUDIO_API_KEY:
          this.env?.LMSTUDIO_API_KEY ?? process.env.LMSTUDIO_API_KEY ?? "lmstudio"
      },
      stdio: ["pipe", "pipe", "pipe"]
    }) as ProcessSpawnPipeChild;

    this.childProcess = child;
    this.processExited = false;
    this.lastExitCode = null;

    if (!child.stdin || !child.stdout) {
      throw new DshSdkChannelError(
        "DSH_CHANNEL_SPAWN_FAILED: Failed to spawn dsh process: stdio pipes not available. context: channel=dsh"
      );
    }

    if (child.stderr) {
      child.stderr.on("data", (chunk: Buffer | string) => {
        this.lastActivityAt = Date.now();
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf-8");
        const lines = text.split("\n");
        for (const line of lines) {
          if (line.length > 0) {
            this.recentStderr.push(line);
            if (this.recentStderr.length > 50) {
              this.recentStderr.shift();
            }
          }
        }
        this.onStderr?.(text);
      });
    }

    child.on("error", (err: Error) => {
      this.handleProcessError(err);
    });

    child.on("close", (code: number | null) => {
      this.handleProcessClose(code);
    });

    return child;
  }

  private attachRpcClient(child: ProcessSpawnPipeChild): JsonRpcStdioClient {
    const client = new JsonRpcStdioClient(
      child.stdout as Readable,
      child.stdin as Writable,
      {
        defaultTimeoutMs: this.defaultRequestTimeoutMs,
        ...this.rpcClientOptions
      }
    );
    this.rpcClient = client;

    client.onNotification((method: string, params: unknown) => {
      this.handleNotification(method, params);
    });

    client.start();
    return client;
  }

  async prompt(input: AgentChannelPromptInput): Promise<AgentChannelPromptResult> {
    this.assertOperational();

    let contentBlocks: readonly AgentChannelContentBlock[];
    if (input.contentBlocks && input.contentBlocks.length > 0) {
      contentBlocks = input.contentBlocks;
    } else if (input.text !== undefined) {
      contentBlocks = [{ type: "text", text: input.text }];
    } else {
      contentBlocks = [{ type: "text", text: "" }];
    }

    this.lastActivityAt = Date.now();
    this.sessionStatuses.set(input.sessionId, "running");
    this.notifyStatusListeners({
      sessionId: input.sessionId,
      status: "running"
    });

    let result: { messageId: string };
    try {
      result = await this.rpcClient!.request<{ messageId: string }>(
        "session/prompt",
        {
          sessionId: input.sessionId,
          contentBlocks
        }
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("already exists")) {
        await this.rpcClient!.request("session/resume", {
          sessionId: input.sessionId
        });
        result = await this.rpcClient!.request<{ messageId: string }>(
          "session/prompt",
          {
            sessionId: input.sessionId,
            contentBlocks
          }
        );
      } else {
        throw err;
      }
    }

    return {
      messageId: result?.messageId ?? `msg-${Date.now()}`
    };
  }

  async wait(sessionId: string, options?: AgentChannelWaitOptions): Promise<void> {
    this.assertOperational();

    this.lastActivityAt = Date.now();
    const explicitTimeoutMs = options?.timeoutMs ?? this.defaultWaitTimeoutMs;
    const idleTimeoutMs = options?.idleTimeoutMs ?? this.defaultIdleTimeoutMs;

    const abortController = new AbortController();
    const forwardSignal = options?.signal;
    if (forwardSignal) {
      if (forwardSignal.aborted) {
        abortController.abort(forwardSignal.reason);
      } else {
        forwardSignal.addEventListener("abort", () => abortController.abort(forwardSignal.reason), { once: true });
      }
    }

    let intervalTimer: NodeJS.Timeout | null = null;
    if (idleTimeoutMs > 0 && Number.isFinite(idleTimeoutMs)) {
      const checkIntervalMs = Math.min(10_000, Math.max(1000, Math.floor(idleTimeoutMs / 6)));
      intervalTimer = setInterval(() => {
        if (Date.now() - this.lastActivityAt >= idleTimeoutMs) {
          abortController.abort(
            new DshSdkChannelError(
              `DSH_IDLE_TIMEOUT: Agent session '${sessionId}' was idle with no activity for ${idleTimeoutMs}ms. context: session=${sessionId}`
            )
          );
        }
      }, checkIntervalMs);
    }

    try {
      await this.rpcClient!.request<Record<string, unknown>>(
        "session/wait",
        { sessionId },
        { timeoutMs: explicitTimeoutMs, signal: abortController.signal }
      );
    } catch (err: unknown) {
      if (abortController.signal.aborted) {
        const msg = abortController.signal.reason instanceof Error ? abortController.signal.reason.message : String(abortController.signal.reason);
        throw new DshSdkChannelError(`DSH_WAIT_ABORTED: Wait was aborted: ${msg}. context: session=${sessionId}`);
      }
      throw err;
    } finally {
      if (intervalTimer) clearInterval(intervalTimer);
    }

    this.sessionStatuses.set(sessionId, "idle");
    this.notifyStatusListeners({
      sessionId,
      status: "idle"
    });
  }

  async shutdown(options?: AgentChannelShutdownOptions): Promise<void> {
    if (this.isClosed) {
      return;
    }

    try {
      if (this.rpcClient && this.rpcClient.isRunning && !this.processExited) {
        await this.rpcClient.request("shutdown", {}, {
          timeoutMs: options?.timeoutMs ?? 5000,
          signal: options?.signal
        });
      }
    } catch {
      // Ignored during graceful shutdown
    } finally {
      this.cleanup();
    }
  }

  onEvent(listener: (envelope: AgentChannelEventEnvelope) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  onStatus(listener: (envelope: AgentChannelStatusEnvelope) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  getStatus(sessionId?: string): AgentChannelStatus {
    if (this.isClosed) {
      return "closed";
    }
    if (!this.isInitialized) {
      return "uninitialized";
    }
    if (sessionId !== undefined) {
      return this.sessionStatuses.get(sessionId) ?? "idle";
    }
    for (const status of this.sessionStatuses.values()) {
      if (status === "running") {
        return "running";
      }
    }
    return "idle";
  }

  isAlive(): boolean {
    return (
      this.childProcess !== null &&
      !this.processExited &&
      !this.isClosed &&
      this.rpcClient !== null &&
      this.rpcClient.isRunning
    );
  }

  get exitCode(): number | null {
    return this.lastExitCode;
  }

  private assertOperational(): void {
    if (this.isClosed) {
      throw new DshSdkChannelError(
        "DSH_CHANNEL_CLOSED: DshSdkChannel is closed. context: channel=dsh"
      );
    }
    if (!this.isInitialized || !this.rpcClient || !this.rpcClient.isRunning) {
      throw new DshSdkChannelError(
        "DSH_CHANNEL_NOT_INITIALIZED: DshSdkChannel is not initialized or process is not running. context: channel=dsh"
      );
    }
    if (this.processExited) {
      throw new DshSdkChannelError(
        `DSH_PROCESS_EXITED: dsh process exited unexpectedly with code ${this.lastExitCode}. context: channel=dsh`
      );
    }
  }

  private handleNotification(method: string, params: unknown): void {
    if (typeof params !== "object" || params === null) {
      return;
    }

    const payload = params as Record<string, unknown>;
    this.lastActivityAt = Date.now();

    if (method === "session.event") {
      const sessionId = typeof payload.sessionId === "string" ? payload.sessionId : "";
      const event = (payload.event as Record<string, unknown>) ?? {};
      const envelope: AgentChannelEventEnvelope = { sessionId, event };
      for (const listener of this.eventListeners) {
        try {
          listener(envelope);
        } catch {
          // Listener errors do not interrupt channel event loop
        }
      }
      return;
    }

    if (method === "session.status") {
      const sessionId = typeof payload.sessionId === "string" ? payload.sessionId : "";
      const status = payload.status === "running" ? "running" : "idle";
      this.sessionStatuses.set(sessionId, status);
      this.notifyStatusListeners({ sessionId, status });
      return;
    }
  }

  private notifyStatusListeners(envelope: AgentChannelStatusEnvelope): void {
    for (const listener of this.statusListeners) {
      try {
        listener(envelope);
      } catch {
        // Listener errors do not interrupt channel event loop
      }
    }
  }

  private handleProcessError(err: Error): void {
    if (this.rpcClient) {
      this.rpcClient.close(err);
    }
  }

  private handleProcessClose(code: number | null): void {
    this.processExited = true;
    this.lastExitCode = code;
    if (this.rpcClient) {
      const stderrSuffix =
        this.recentStderr.length > 0
          ? ` Recent stderr:\n${this.recentStderr.slice(-10).join("\n")}`
          : "";
      this.rpcClient.close(
        new Error(`dsh process exited with code ${code}.${stderrSuffix}`)
      );
    }
  }

  private cleanupChildOnly(): void {
    if (this.rpcClient) {
      this.rpcClient.close();
      this.rpcClient = null;
    }
    if (this.childProcess && !this.processExited) {
      try {
        this.childProcess.kill("SIGTERM");
      } catch {
        // Ignored
      }
    }
    this.childProcess = null;
  }

  private cleanup(): void {
    this.isClosed = true;
    this.cleanupChildOnly();
  }
}
