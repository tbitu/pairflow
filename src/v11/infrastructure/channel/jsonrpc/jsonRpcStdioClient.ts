import type { Readable, Writable } from "node:stream";

export class JsonRpcResponseError extends Error {
  readonly code: number | undefined;
  readonly data: unknown;

  constructor(code: number | undefined, message: string, data?: unknown) {
    super(message);
    this.name = "JsonRpcResponseError";
    this.code = code;
    this.data = data;
  }
}

export class JsonRpcStreamClosedError extends Error {
  constructor(message = "Cannot perform operation; JSON-RPC stream closed. context: client=json_rpc_stdio") {
    super(message.startsWith("JSON_RPC_STREAM_CLOSED:") ? message : `JSON_RPC_STREAM_CLOSED: ${message}`);
    this.name = "JsonRpcStreamClosedError";
  }
}

export class JsonRpcTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(method: string, timeoutMs: number) {
    super(`JSON_RPC_TIMEOUT: Request '${method}' timed out after ${timeoutMs}ms. context: method=${method}`);
    this.name = "JsonRpcTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export class JsonRpcAbortError extends Error {
  constructor(method: string) {
    super(`JSON_RPC_REQUEST_ABORTED: Request '${method}' was aborted. context: method=${method}`);
    this.name = "JsonRpcAbortError";
  }
}

export interface JsonRpcStdioClientOptions {
  defaultTimeoutMs?: number | undefined;
  onMalformedLine?: ((line: string, error: unknown) => void) | undefined;
}

interface PendingRequestEntry {
  method: string;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: NodeJS.Timeout | null;
  abortCleanup: (() => void) | null;
}

export type JsonRpcNotificationListener = (method: string, params: unknown) => void;
export type JsonRpcRequestHandler = (params: unknown) => Promise<unknown>;

export class JsonRpcStdioClient {
  private readonly input: Readable;
  private readonly output: Writable;
  private readonly defaultTimeoutMs: number;
  private readonly onMalformedLine: ((line: string, error: unknown) => void) | undefined;

  private nextId = 1;
  private buffer = "";
  private isStarted = false;
  private isClosed = false;

  private readonly pending = new Map<string | number, PendingRequestEntry>();
  private readonly notificationListeners = new Set<JsonRpcNotificationListener>();
  private readonly requestHandlers = new Map<string, JsonRpcRequestHandler>();

  private readonly onDataHandler = (chunk: Buffer | string): void => {
    this.handleChunk(chunk);
  };

  private readonly onEndHandler = (): void => {
    this.handleStreamClose(new JsonRpcStreamClosedError("JSON-RPC input stream ended"));
  };

  private readonly onCloseHandler = (): void => {
    this.handleStreamClose(new JsonRpcStreamClosedError("JSON-RPC input stream closed"));
  };

  private readonly onErrorHandler = (error: Error): void => {
    this.handleStreamClose(error);
  };

  constructor(
    input: Readable,
    output: Writable,
    options: JsonRpcStdioClientOptions = {}
  ) {
    this.input = input;
    this.output = output;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 60_000;
    this.onMalformedLine = options.onMalformedLine;
  }

  /**
   * Begins reading and parsing newline-delimited JSON-RPC frames from input.
   */
  start(): void {
    if (this.isStarted || this.isClosed) {
      return;
    }
    this.isStarted = true;

    this.input.on("data", this.onDataHandler);
    this.input.on("end", this.onEndHandler);
    this.input.on("close", this.onCloseHandler);
    this.input.on("error", this.onErrorHandler);
    this.output.on("error", this.onErrorHandler);
  }

  /**
   * Sends a JSON-RPC 2.0 request and awaits its response.
   */
  async request<TResult = unknown>(
    method: string,
    params?: unknown,
    options?: { timeoutMs?: number | undefined; signal?: AbortSignal | undefined }
  ): Promise<TResult> {
    if (this.isClosed) {
      throw new JsonRpcStreamClosedError(`Cannot send request; client is closed. context: method=${method}`);
    }

    if (options?.signal?.aborted) {
      throw new JsonRpcAbortError(method); // context: method=${method}
    }

    const id = this.nextId++;
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;

    return new Promise<TResult>((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      let abortCleanup: (() => void) | null = null;

      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          if (abortCleanup) {
            abortCleanup();
          }
          reject(new JsonRpcTimeoutError(method, timeoutMs));
        }, timeoutMs);
      }

      if (options?.signal) {
        const onAbort = (): void => {
          this.pending.delete(id);
          if (timer) {
            clearTimeout(timer);
          }
          reject(new JsonRpcAbortError(method));
        };
        options.signal.addEventListener("abort", onAbort, { once: true });
        abortCleanup = () => {
          options.signal?.removeEventListener("abort", onAbort);
        };
      }

      this.pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        abortCleanup
      });

      const message: Record<string, unknown> = {
        jsonrpc: "2.0",
        id,
        method
      };
      if (params !== undefined) {
        message.params = params;
      }

      this.writeFrame(message).catch((writeError: unknown) => {
        const entry = this.pending.get(id);
        if (entry) {
          this.pending.delete(id);
          if (entry.timer) {
            clearTimeout(entry.timer);
          }
          if (entry.abortCleanup) {
            entry.abortCleanup();
          }
          entry.reject(writeError);
        }
      });
    });
  }

  /**
   * Sends a JSON-RPC 2.0 notification (fire-and-forget, no id).
   */
  notify(method: string, params?: unknown): void {
    if (this.isClosed) {
      return;
    }

    const message: Record<string, unknown> = {
      jsonrpc: "2.0",
      method
    };
    if (params !== undefined) {
      message.params = params;
    }

    void this.writeFrame(message);
  }

  /**
   * Registers a listener for server-to-client notifications.
   */
  onNotification(listener: JsonRpcNotificationListener): () => void {
    this.notificationListeners.add(listener);
    return () => {
      this.notificationListeners.delete(listener);
    };
  }

  /**
   * Registers a handler for client-to-server requests.
   */
  onRequest(method: string, handler: JsonRpcRequestHandler): () => void {
    this.requestHandlers.set(method, handler);
    return () => {
      this.requestHandlers.delete(method);
    };
  }

  /**
   * Closes the transport, detaches listeners, and rejects pending requests.
   */
  close(error?: Error): void {
    if (this.isClosed) {
      return;
    }
    this.isClosed = true;

    this.input.removeListener("data", this.onDataHandler);
    this.input.removeListener("end", this.onEndHandler);
    this.input.removeListener("close", this.onCloseHandler);
    this.input.removeListener("error", this.onErrorHandler);
    this.output.removeListener("error", this.onErrorHandler);

    const closeErr = error ?? new JsonRpcStreamClosedError();
    for (const [, entry] of this.pending) {
      if (entry.timer) {
        clearTimeout(entry.timer);
      }
      if (entry.abortCleanup) {
        entry.abortCleanup();
      }
      entry.reject(closeErr);
    }
    this.pending.clear();
    this.notificationListeners.clear();
    this.requestHandlers.clear();
  }

  get isRunning(): boolean {
    return this.isStarted && !this.isClosed;
  }

  private handleChunk(chunk: Buffer | string): void {
    this.buffer += typeof chunk === "string" ? chunk : chunk.toString("utf-8");

    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const rawLine = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);

      const trimmedLine = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (trimmedLine.trim().length > 0) {
        this.processLine(trimmedLine);
      }

      newlineIndex = this.buffer.indexOf("\n");
    }
  }

  private processLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      if (this.onMalformedLine) {
        this.onMalformedLine(line, err);
      }
      return;
    }

    if (typeof parsed !== "object" || parsed === null) {
      return;
    }

    const record = parsed as Record<string, unknown>;

    // Case 1: Incoming Response to an earlier request (has id, no method)
    if ("id" in record && !("method" in record)) {
      this.handleIncomingResponse(record);
      return;
    }

    // Case 2: Incoming Request (has id and method)
    if ("id" in record && typeof record.method === "string") {
      this.handleIncomingRequest(record as { id: string | number; method: string; params?: unknown });
      return;
    }

    // Case 3: Incoming Notification (has method, no id)
    if (!("id" in record) && typeof record.method === "string") {
      this.handleIncomingNotification(record.method, record.params);
      return;
    }
  }

  private handleIncomingResponse(response: Record<string, unknown>): void {
    const id = response.id as string | number;
    const entry = this.pending.get(id);
    if (!entry) {
      return;
    }

    this.pending.delete(id);
    if (entry.timer) {
      clearTimeout(entry.timer);
    }
    if (entry.abortCleanup) {
      entry.abortCleanup();
    }

    if ("error" in response && response.error !== null && response.error !== undefined) {
      const errObj = response.error as { code?: number; message?: string; data?: unknown };
      const code = typeof errObj.code === "number" ? errObj.code : undefined;
      const message = typeof errObj.message === "string" ? errObj.message : "JSON-RPC error response";
      entry.reject(new JsonRpcResponseError(code, message, errObj.data));
    } else {
      entry.resolve(response.result);
    }
  }

  private handleIncomingNotification(method: string, params: unknown): void {
    for (const listener of this.notificationListeners) {
      try {
        listener(method, params);
      } catch {
        // Notification listener errors do not crash the transport loop
      }
    }
  }

  private handleIncomingRequest(request: { id: string | number; method: string; params?: unknown }): void {
    const handler = this.requestHandlers.get(request.method);
    if (!handler) {
      void this.writeFrame({
        jsonrpc: "2.0",
        id: request.id,
        error: {
          code: -32601,
          message: `Method '${request.method}' not found`
        }
      });
      return;
    }

    handler(request.params)
      .then((result) => {
        return this.writeFrame({
          jsonrpc: "2.0",
          id: request.id,
          result
        });
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        return this.writeFrame({
          jsonrpc: "2.0",
          id: request.id,
          error: {
            code: -32603,
            message
          }
        });
      });
  }

  private handleStreamClose(error: Error): void {
    this.close(error);
  }

  private async writeFrame(message: Record<string, unknown>): Promise<void> {
    if (this.isClosed) {
      throw new JsonRpcStreamClosedError(); // context: stream_closed
    }

    const serialized = JSON.stringify(message) + "\n";
    return new Promise<void>((resolve, reject) => {
      const written = this.output.write(serialized, "utf-8", (err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
      if (!written && !this.output.writableEnded) {
        this.output.once("drain", () => {
          resolve();
        });
      }
    });
  }
}
