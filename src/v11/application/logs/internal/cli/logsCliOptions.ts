import { parseArgs } from "node:util";

export interface BubbleLogsCommandOptions {
  id: string;
  repo?: string | undefined;
  role?: string | undefined;
  round?: number | undefined;
  step?: number | undefined;
  follow?: boolean | undefined;
  thoughts?: boolean | undefined;
  toolsOnly?: boolean | undefined;
  raw?: boolean | undefined;
  limit?: number | undefined;
  logDir?: string | undefined;
  help: false;
}

export interface BubbleLogsHelpCommandOptions {
  help: true;
}

export type ParsedBubbleLogsCommandOptions =
  | BubbleLogsCommandOptions
  | BubbleLogsHelpCommandOptions;

export function getBubbleLogsHelpText(): string {
  return [
    "Usage:",
    "  pairflow bubble logs [bubble-id] [options]",
    "",
    "Options:",
    "  --id <id>             Bubble id (can also be passed as first argument)",
    "  -f, --follow          Follow stream in real time (tail mode)",
    "  --role <role>         Filter by role: implementer | reviewer | meta_reviewer",
    "  --round <number>      Filter by specific round",
    "  --step <number>       Filter by specific step",
    "  --thoughts            Include model thinking / reasoning blocks (default: true)",
    "  --no-thoughts         Exclude model thinking blocks",
    "  --tools-only          Show only tool calls and command outputs",
    "  --raw                 Output raw NDJSON stream",
    "  -h, --help            Show this help"
  ].join("\n");
}

export function parseBubbleLogsCommandOptions(
  args: string[]
): ParsedBubbleLogsCommandOptions {
  const parsed = parseArgs({
    args,
    options: {
      id: {
        type: "string"
      },
      repo: {
        type: "string"
      },
      "log-dir": {
        type: "string"
      },
      role: {
        type: "string"
      },
      round: {
        type: "string"
      },
      step: {
        type: "string"
      },
      follow: {
        type: "boolean",
        short: "f"
      },
      thoughts: {
        type: "boolean"
      },
      "no-thoughts": {
        type: "boolean"
      },
      "tools-only": {
        type: "boolean"
      },
      raw: {
        type: "boolean"
      },
      limit: {
        type: "string"
      },
      help: {
        type: "boolean",
        short: "h"
      }
    },
    strict: false,
    allowPositionals: true
  });

  if (parsed.values.help ?? false) {
    return { help: true };
  }

  const getString = (val: unknown): string | undefined =>
    typeof val === "string" ? val : undefined;
  const getBoolean = (val: unknown): boolean => val === true;

  const positionalId = parsed.positionals[0];
  const flagId = getString(parsed.values.id);
  const id = flagId ?? positionalId;

  if (id === undefined || id.trim().length === 0) {
    throw new Error(
      "LOGS_ID_REQUIRED: Missing required bubble id (provide as first positional argument or --id <id>)."
    );
  }

  const roundRaw = getString(parsed.values.round);
  const stepRaw = getString(parsed.values.step);
  const limitRaw = getString(parsed.values.limit);

  const round = roundRaw !== undefined ? Number.parseInt(roundRaw, 10) : undefined;
  const step = stepRaw !== undefined ? Number.parseInt(stepRaw, 10) : undefined;
  const limit = limitRaw !== undefined ? Number.parseInt(limitRaw, 10) : undefined;

  const noThoughts = getBoolean(parsed.values["no-thoughts"]);
  const thoughtsVal = parsed.values.thoughts;
  const thoughts = noThoughts ? false : (typeof thoughtsVal === "boolean" ? thoughtsVal : true);

  return {
    id: id.trim(),
    repo: getString(parsed.values.repo),
    logDir: getString(parsed.values["log-dir"]),
    role: getString(parsed.values.role),
    round: round !== undefined && !Number.isNaN(round) ? round : undefined,
    step: step !== undefined && !Number.isNaN(step) ? step : undefined,
    follow: getBoolean(parsed.values.follow),
    thoughts,
    toolsOnly: getBoolean(parsed.values["tools-only"]),
    raw: getBoolean(parsed.values.raw),
    limit: limit !== undefined && !Number.isNaN(limit) ? limit : undefined,
    help: false
  };
}
