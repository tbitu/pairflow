import type { StructuredAgentRunnerOutput } from "../../../../shared/planWatchRunner/agentRunnerBridgeContract.js";
import {
  parseStructuredAgentRunnerOutput,
  parseStructuredAgentRunnerRecord
} from "../../../../shared/planWatchRunner/agentRunnerBridgeResult.js";

export interface ParsedDshStream {
  rawLines: readonly string[];
  events: readonly DshJsonEvent[];
  /** True when stdout is non-empty but no JSON event lines could be parsed. */
  malformed: boolean;
  finalOutput: StructuredAgentRunnerOutput | null;
  runnerSummary: string | undefined;
  dshSessionId?: string | undefined;
}

export interface DshJsonEvent {
  line: string;
  value: Record<string, unknown>;
}

/**
 * Parse `dsh --profile headless --json` stdout.
 *
 * `dsh --profile headless --json` emits newline-delimited JSON events on stdout:
 * - `{"type":"session","sessionId":"session-...","cwd":"..."}`
 * - `{"type":"status","phase":"turn_start"|"step_start"|"step_end"|"turn_end",...}`
 * - `{"type":"thinking","text":"..."}`
 * - `{"type":"text","text":"..."}`
 * - `{"type":"tool_call","callId":"...","tool":"...","input":{...}}`
 * - `{"type":"tool_result","callId":"...","status":"completed"|"error","result":"..."}`
 * - `{"type":"final","text":"..."}`
 */
export function parseDshJsonlStream(stdout: string): ParsedDshStream {
  const rawLines = stdout.split(/\r?\n/u).filter((line) => line.length > 0);
  const events: DshJsonEvent[] = [];
  let runnerSummary: string | undefined;
  let dshSessionId: string | undefined;

  for (const line of rawLines) {
    const parsed = parseJsonObject(line);
    if (parsed === null) {
      continue;
    }
    events.push({ line, value: parsed });
    dshSessionId ??= extractDshSessionId(parsed);
    const messageText = extractDshMessageText(parsed);
    if (messageText === undefined) {
      continue;
    }
    runnerSummary = messageText;
  }

  const finalOutput =
    parseStructuredAgentRunnerOutput(stdout)
    ?? (runnerSummary !== undefined
      ? (parseStructuredDshMessageText(runnerSummary)
        ?? parseStructuredAgentRunnerOutput(runnerSummary))
      : null);

  return {
    rawLines,
    events,
    malformed: rawLines.length > 0 && events.length === 0,
    finalOutput,
    runnerSummary,
    ...(dshSessionId !== undefined ? { dshSessionId } : {})
  };
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractDshMessageText(event: Record<string, unknown>): string | undefined {
  if (
    (event.type === "final" || event.type === "text" || event.type === undefined)
    && typeof event.text === "string"
    && event.text.length > 0
  ) {
    return event.text;
  }
  if (typeof event.message === "string" && event.message.length > 0) {
    return event.message;
  }
  return undefined;
}

function extractDshSessionId(event: Record<string, unknown>): string | undefined {
  const candidate =
    typeof event.sessionId === "string"
      ? event.sessionId
      : typeof event.session_id === "string"
        ? event.session_id
        : undefined;
  return candidate !== undefined && candidate.length > 0 ? candidate : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseStructuredDshMessageText(
  text: string
): StructuredAgentRunnerOutput | null {
  const parsed = parseJsonObject(text);
  if (parsed === null) {
    return null;
  }
  return parseStructuredAgentRunnerRecord(parsed);
}
