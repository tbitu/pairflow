import { parseArgs } from "node:util";

export interface BubbleStartCommandOptions {
  id: string;
  repo?: string;
  attach: boolean;
  channel: "headless" | "tmux";
  help: false;
}

export interface BubbleStartHelpCommandOptions {
  help: true;
}

export type ParsedBubbleStartCommandOptions =
  | BubbleStartCommandOptions
  | BubbleStartHelpCommandOptions;

export function getBubbleStartHelpText(): string {
  return [
    "Usage:",
    "  pairflow bubble start --id <id> [--repo <path>]",
    "  Starts CREATED bubbles and launches the background supervisor daemon.",
    "",
    "Options:",
    "  --id <id>                 Bubble id",
    "  --repo <path>             Optional repository path (defaults to cwd ancestry lookup)",
    "  -h, --help                Show this help"
  ].join("\n");
}

export function parseBubbleStartCommandOptions(
  args: string[]
): ParsedBubbleStartCommandOptions {
  const parsed = parseArgs({
    args,
    options: {
      id: {
        type: "string"
      },
      repo: {
        type: "string"
      },
      attach: {
        type: "boolean"
      },
      channel: {
        type: "string"
      },
      help: {
        type: "boolean",
        short: "h"
      }
    },
    strict: true,
    allowPositionals: false
  });

  if (parsed.values.help ?? false) {
    return { help: true };
  }

  const id = parsed.values.id;
  if (id === undefined) {
    throw new Error(
      "START_ID_REQUIRED: Missing required option: --id. context: command_name=start."
    );
  }

  const rawChannel = parsed.values.channel;
  if (parsed.values.attach || rawChannel === "tmux") {
    throw new Error(
      "START_TMUX_UNSUPPORTED: tmux is no longer supported; Pairflow runs exclusively headless with the background supervisor. Use `pairflow bubble logs <id> -f` to monitor execution."
    );
  }

  if (rawChannel !== undefined && rawChannel !== "headless") {
    throw new Error(
      `START_CHANNEL_INVALID: --channel must be 'headless'. context: command_name=start channel=${rawChannel}.`
    );
  }

  return {
    id,
    ...(parsed.values.repo !== undefined ? { repo: parsed.values.repo } : {}),
    attach: false,
    channel: "headless",
    help: false
  };
}
