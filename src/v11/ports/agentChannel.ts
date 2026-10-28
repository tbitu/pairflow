/**
 * Port contract for direct agent communication channels (Headless JSON-RPC / SDK / ACP).
 *
 * Part of the Headless Agent Daemon architecture (Phase 1).
 * Replaces terminal-multiplexer scraping with structured bidirectional stdio IPC.
 */

export type AgentChannelStatus = "idle" | "running" | "uninitialized" | "closed";

export interface AgentChannelTextContentBlock {
  type: "text";
  text: string;
}

export interface AgentChannelImageContentBlock {
  type: "image";
  data: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
}

export type AgentChannelContentBlock =
  | AgentChannelTextContentBlock
  | AgentChannelImageContentBlock
  | Record<string, unknown>;

export interface AgentChannelInitConfig {
  cwd: string;
  provider?: string | undefined;
  model?: string | undefined;
  reasoningEffort?: string | undefined;
  maxTokens?: number | undefined;
}

export interface AgentChannelInitResult {
  serverInfo: {
    name: string;
    version: string;
  };
}

export interface AgentChannelPromptInput {
  sessionId: string;
  text?: string | undefined;
  contentBlocks?: readonly AgentChannelContentBlock[] | undefined;
}

export interface AgentChannelPromptResult {
  messageId: string;
}

export interface AgentChannelWaitOptions {
  timeoutMs?: number | undefined;
  idleTimeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface AgentChannelEventEnvelope {
  sessionId: string;
  event: Record<string, unknown>;
}

export interface AgentChannelStatusEnvelope {
  sessionId: string;
  status: "idle" | "running";
}

export interface AgentChannelShutdownOptions {
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface AgentChannelPort {
  /**
   * Initializes the channel and underlying agent runtime.
   */
  initialize(config: AgentChannelInitConfig): Promise<AgentChannelInitResult>;

  /**
   * Enqueues a prompt/instruction turn to the specified session.
   */
  prompt(input: AgentChannelPromptInput): Promise<AgentChannelPromptResult>;

  /**
   * Waits for the specified session (and any managed sub-agents) to reach quiescence (idle).
   */
  wait(sessionId: string, options?: AgentChannelWaitOptions): Promise<void>;

  /**
   * Requests a clean shutdown of the runtime.
   */
  shutdown(options?: AgentChannelShutdownOptions): Promise<void>;

  /**
   * Subscribes to granular session events (thoughts, tool calls, tool results).
   */
  onEvent(listener: (envelope: AgentChannelEventEnvelope) => void): () => void;

  /**
   * Subscribes to session status transitions (running <-> idle).
   */
  onStatus(listener: (envelope: AgentChannelStatusEnvelope) => void): () => void;

  /**
   * Gets the current known status of a session, or overall channel status.
   */
  getStatus(sessionId?: string): AgentChannelStatus;

  /**
   * Whether the underlying process/connection is alive and responsive.
   */
  isAlive(): boolean;
}
