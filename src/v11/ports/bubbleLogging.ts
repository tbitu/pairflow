/**
 * Port contract for structured bubble event logging and journald pipeline.
 *
 * Part of the Headless Agent Daemon architecture (Phase 2).
 */

export type BubbleLogEventKind =
  | "thought"
  | "tool_call"
  | "tool_result"
  | "status"
  | "emit"
  | "lifecycle"
  | "error";

export interface BubbleLogEntry {
  timestamp?: string | undefined;
  bubbleId: string;
  role: string;
  round: number;
  step?: number | undefined;
  kind: BubbleLogEventKind;
  message?: string | undefined;
  payload?: Record<string, unknown> | undefined;
}

export interface BubbleLogFilterOptions {
  role?: string | undefined;
  round?: number | undefined;
  step?: number | undefined;
  kind?: BubbleLogEventKind | undefined;
  thoughts?: boolean | undefined;
  toolsOnly?: boolean | undefined;
  limit?: number | undefined;
}

export interface BubbleLogPipelinePort {
  append(entry: BubbleLogEntry): Promise<void>;
  readEntries(options?: BubbleLogFilterOptions): Promise<BubbleLogEntry[]>;
  close(): Promise<void>;
}
