import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import type { Writable } from "node:stream";

import type {
  BubbleLogEntry,
  BubbleLogFilterOptions,
  BubbleLogPipelinePort
} from "../../ports/bubbleLogging.js";
import { formatLogEntryMessage } from "../../shared/logging/bubbleLogFormatting.js";

export interface BubbleLogPipelineOptions {
  logDir?: string | undefined;
  enableJournald?: boolean | undefined;
  systemdCatCommand?: string | undefined;
}

function matchesFilter(entry: BubbleLogEntry, options: BubbleLogFilterOptions): boolean {
  if (options.role && entry.role !== options.role) {
    return false;
  }
  if (options.round !== undefined && entry.round !== options.round) {
    return false;
  }
  if (options.step !== undefined && entry.step !== options.step) {
    return false;
  }
  if (options.kind && entry.kind !== options.kind) {
    return false;
  }
  if (options.thoughts === false && entry.kind === "thought") {
    return false;
  }
  if (options.toolsOnly && entry.kind !== "tool_call" && entry.kind !== "tool_result") {
    return false;
  }
  return true;
}

export { formatLogEntryMessage } from "../../shared/logging/bubbleLogFormatting.js";

export class BubbleLogPipeline implements BubbleLogPipelinePort {
  private readonly bubbleId: string;
  private readonly logDir: string;
  private readonly enableJournald: boolean;
  private readonly systemdCatCommand: string;

  private isClosed = false;
  private dirEnsured = false;
  private journaldFailed = false;

  private readonly journalStreams = new Map<string, Writable>();

  constructor(bubbleId: string, options: BubbleLogPipelineOptions = {}) {
    this.bubbleId = bubbleId;
    this.logDir = options.logDir ?? join(process.cwd(), ".pairflow", "bubbles", bubbleId, "logs");
    this.enableJournald = options.enableJournald ?? true;
    this.systemdCatCommand = options.systemdCatCommand ?? "systemd-cat";
  }

  async append(entryInput: BubbleLogEntry): Promise<void> {
    if (this.isClosed) {
      return;
    }

    const timestamp = entryInput.timestamp ?? new Date().toISOString();
    const entry: BubbleLogEntry = {
      ...entryInput,
      timestamp,
      bubbleId: entryInput.bubbleId || this.bubbleId
    };

    const line = JSON.stringify(entry) + "\n";

    await this.ensureDir();

    // 1. Local worktree NDJSON log sink
    const roleFile = join(this.logDir, `${entry.role}.ndjson`);
    const combinedFile = join(this.logDir, "combined.ndjson");

    try {
      await Promise.all([
        appendFile(roleFile, line, "utf-8"),
        appendFile(combinedFile, line, "utf-8")
      ]);
    } catch {
      // Inability to write file should not bring down the supervisor, but retry dir check
      this.dirEnsured = false;
    }

    // 2. Journald log sink
    if (this.enableJournald && !this.journaldFailed) {
      this.writeToJournald(entry);
    }
  }

  async readEntries(options: BubbleLogFilterOptions = {}): Promise<BubbleLogEntry[]> {
    const filename = options.role ? `${options.role}.ndjson` : "combined.ndjson";
    const filePath = join(this.logDir, filename);

    let content: string;
    try {
      content = await readFile(filePath, "utf-8");
    } catch {
      return [];
    }

    const lines = content.split("\n");
    const entries: BubbleLogEntry[] = [];

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      try {
        const entry = JSON.parse(trimmed) as BubbleLogEntry;
        if (matchesFilter(entry, options)) {
          entries.push(entry);
        }
      } catch {
        // Skip corrupted line
      }
    }

    if (options.limit !== undefined && options.limit > 0 && entries.length > options.limit) {
      return entries.slice(-options.limit);
    }

    return entries;
  }

  close(): Promise<void> {
    if (this.isClosed) {
      return Promise.resolve();
    }
    this.isClosed = true;

    for (const [, stream] of this.journalStreams) {
      try {
        stream.end();
      } catch {
        // Ignored
      }
    }
    this.journalStreams.clear();
    return Promise.resolve();
  }

  private async ensureDir(): Promise<void> {
    if (this.dirEnsured) {
      return;
    }
    try {
      await mkdir(this.logDir, { recursive: true });
      this.dirEnsured = true;
    } catch {
      // Ignored
    }
  }

  private writeToJournald(entry: BubbleLogEntry): void {
    const stream = this.getOrCreateJournalStream(entry.role);
    if (!stream) {
      return;
    }

    const formatted = formatLogEntryMessage(entry);
    try {
      stream.write(formatted + "\n");
    } catch {
      // Ignore write errors to journal stream
    }
  }

  private getOrCreateJournalStream(role: string): Writable | null {
    const existing = this.journalStreams.get(role);
    if (existing) {
      return existing;
    }

    const identifier = `pairflow-${this.bubbleId}-${role}`;
    try {
      const child = spawn(this.systemdCatCommand, ["-t", identifier, "-p", "info"], {
        stdio: ["pipe", "ignore", "ignore"],
        detached: false
      });

      child.on("error", () => {
        this.journaldFailed = true;
        this.journalStreams.delete(role);
      });

      if (!child.stdin) {
        return null;
      }

      this.journalStreams.set(role, child.stdin);
      return child.stdin;
    } catch {
      this.journaldFailed = true;
      return null;
    }
  }
}
