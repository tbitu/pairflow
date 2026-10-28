import type { BubbleLogEntry } from "../../ports/bubbleLogging.js";

export function formatLogEntryMessage(entry: BubbleLogEntry): string {
  const parts: string[] = [];

  const roundPart = `[r${entry.round}]`;
  const stepPart = entry.step !== undefined ? `[s${entry.step}]` : "";
  const prefix = `${roundPart}${stepPart} [${entry.kind.toUpperCase()}]`;

  if (entry.message && entry.message.trim().length > 0) {
    parts.push(`${prefix} ${entry.message.trim()}`);
  } else if (entry.payload) {
    if (entry.kind === "thought" && typeof entry.payload.content === "string") {
      parts.push(`${prefix} ${entry.payload.content.trim()}`);
    } else if (entry.kind === "tool_call" && typeof entry.payload.name === "string") {
      const toolInput = entry.payload.input ? ` ${JSON.stringify(entry.payload.input)}` : "";
      parts.push(`${prefix} ${entry.payload.name}${toolInput}`);
    } else if (entry.kind === "tool_result") {
      const output = typeof entry.payload.output === "string" ? entry.payload.output : JSON.stringify(entry.payload);
      parts.push(`${prefix} ${output.slice(0, 300)}`);
    } else if (entry.kind === "status" && typeof entry.payload.status === "string") {
      parts.push(`${prefix} status -> ${entry.payload.status}`);
    } else {
      parts.push(`${prefix} ${JSON.stringify(entry.payload)}`);
    }
  } else {
    parts.push(prefix);
  }

  return parts.join("\n");
}
