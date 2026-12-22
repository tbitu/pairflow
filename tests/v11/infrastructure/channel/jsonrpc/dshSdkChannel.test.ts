import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import type {
  AgentChannelEventEnvelope,
  AgentChannelStatusEnvelope
} from "../../../../../src/v11/ports/agentChannel.js";
import type {
  ProcessSpawnPipeChild,
  ProcessSpawnPort
} from "../../../../../src/v11/ports/processSpawn.js";
import { DshSdkChannel } from "../../../../../src/v11/infrastructure/channel/jsonrpc/dshSdkChannel.js";

interface MockJsonRpcFrame {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

function parseFrame(chunk: Buffer): MockJsonRpcFrame {
  return JSON.parse(chunk.toString("utf-8").trim()) as MockJsonRpcFrame;
}

interface MockProcessControls {
  child: ProcessSpawnPipeChild;
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  emitter: EventEmitter;
  killSpy: ReturnType<typeof vi.fn>;
}

function createMockProcess(): MockProcessControls {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const killSpy = vi.fn();

  const child: ProcessSpawnPipeChild = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    kill: killSpy,
    on: emitter.on.bind(emitter),
    once: emitter.once.bind(emitter)
  }) as unknown as ProcessSpawnPipeChild;

  return { child, stdin, stdout, stderr, emitter, killSpy };
}

describe("DshSdkChannel", () => {
  it("spawns dsh --profile sdk, initializes runtime, and verifies serverInfo", async () => {
    const mock = createMockProcess();
    const spawnSpy = vi.fn().mockReturnValue(mock.child);
    const processSpawn: ProcessSpawnPort = spawnSpy as unknown as ProcessSpawnPort;

    const channel = new DshSdkChannel({
      processSpawn,
      dshPath: "/usr/local/bin/dsh",
      patchFilePath: "/path/to/cordis.yaml"
    });

    mock.stdin.on("data", (chunk: Buffer) => {
      const frame = parseFrame(chunk);
      if (frame.method === "initialize") {
        expect(frame.params).toMatchObject({
          cwd: "/workspace/bubble-1",
          provider: "deepseek-official",
          model: "deepseek-flash"
        });
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: {
              serverInfo: {
                name: "deepseek-harness-sdk-runtime",
                version: "1.0.0"
              }
            }
          }) + "\n"
        );
      } else if (frame.method === "shutdown") {
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: {}
          }) + "\n"
        );
      }
    });

    const initResult = await channel.initialize({
      cwd: "/workspace/bubble-1"
    });

    expect(spawnSpy).toHaveBeenCalledWith(
      "/usr/local/bin/dsh",
      ["--profile", "sdk", "--patch", "/path/to/cordis.yaml"],
      expect.objectContaining({
        cwd: "/workspace/bubble-1",
        stdio: ["pipe", "pipe", "pipe"]
      })
    );

    expect(initResult.serverInfo.name).toBe("deepseek-harness-sdk-runtime");
    expect(channel.isAlive()).toBe(true);
    expect(channel.getStatus()).toBe("idle");

    await channel.shutdown();
  });

  it("dispatches prompts and awaits turn quiescence via session/wait", async () => {
    const mock = createMockProcess();
    const spawnSpy = vi.fn().mockReturnValue(mock.child);
    const processSpawn: ProcessSpawnPort = spawnSpy as unknown as ProcessSpawnPort;

    const channel = new DshSdkChannel({ processSpawn });

    mock.stdin.on("data", (chunk: Buffer) => {
      const frame = parseFrame(chunk);

      if (frame.method === "initialize") {
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: { serverInfo: { name: "dsh-sdk", version: "1.0" } }
          }) + "\n"
        );
      } else if (frame.method === "session/prompt") {
        expect(frame.params?.sessionId).toBe("session-round-1");
        expect(frame.params?.contentBlocks).toEqual([
          { type: "text", text: "Implement the feature" }
        ]);
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: { messageId: "msg-1234" }
          }) + "\n"
        );
      } else if (frame.method === "session/wait") {
        expect(frame.params?.sessionId).toBe("session-round-1");
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: {}
          }) + "\n"
        );
      } else if (frame.method === "shutdown") {
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: {}
          }) + "\n"
        );
      }
    });

    await channel.initialize({ cwd: "/repo" });

    // Prompt dispatch
    const promptResult = await channel.prompt({
      sessionId: "session-round-1",
      text: "Implement the feature"
    });
    expect(promptResult.messageId).toBe("msg-1234");
    expect(channel.getStatus("session-round-1")).toBe("running");

    // Wait for quiescence
    await channel.wait("session-round-1");
    expect(channel.getStatus("session-round-1")).toBe("idle");

    await channel.shutdown();
  });

  it("receives session.event and session.status notifications", async () => {
    const mock = createMockProcess();
    const spawnSpy = vi.fn().mockReturnValue(mock.child);
    const processSpawn: ProcessSpawnPort = spawnSpy as unknown as ProcessSpawnPort;

    const channel = new DshSdkChannel({ processSpawn });

    mock.stdin.on("data", (chunk: Buffer) => {
      const frame = parseFrame(chunk);
      if (frame.method === "initialize") {
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: { serverInfo: { name: "dsh-sdk", version: "1.0" } }
          }) + "\n"
        );
      } else if (frame.method === "shutdown") {
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: {}
          }) + "\n"
        );
      }
    });

    const receivedEvents: AgentChannelEventEnvelope[] = [];
    const receivedStatuses: AgentChannelStatusEnvelope[] = [];

    channel.onEvent((envelope) => {
      receivedEvents.push(envelope);
    });
    channel.onStatus((envelope) => {
      receivedStatuses.push(envelope);
    });

    await channel.initialize({ cwd: "/repo" });

    // Emit session.status notification
    mock.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session.status",
        params: { sessionId: "sess-2", status: "running" }
      }) + "\n"
    );

    // Emit session.event notification (thought)
    mock.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session.event",
        params: {
          sessionId: "sess-2",
          event: {
            type: "thought",
            content: "Checking repository structure"
          }
        }
      }) + "\n"
    );

    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(receivedStatuses).toEqual([
      { sessionId: "sess-2", status: "running" }
    ]);
    expect(channel.getStatus("sess-2")).toBe("running");

    expect(receivedEvents).toEqual([
      {
        sessionId: "sess-2",
        event: {
          type: "thought",
          content: "Checking repository structure"
        }
      }
    ]);

    await channel.shutdown();
  });

  it("gracefully shuts down with shutdown JSON-RPC request", async () => {
    const mock = createMockProcess();
    const spawnSpy = vi.fn().mockReturnValue(mock.child);
    const processSpawn: ProcessSpawnPort = spawnSpy as unknown as ProcessSpawnPort;

    const channel = new DshSdkChannel({ processSpawn });

    let shutdownReceived = false;
    mock.stdin.on("data", (chunk: Buffer) => {
      const frame = parseFrame(chunk);
      if (frame.method === "initialize") {
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: { serverInfo: { name: "dsh-sdk", version: "1.0" } }
          }) + "\n"
        );
      } else if (frame.method === "shutdown") {
        shutdownReceived = true;
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: {}
          }) + "\n"
        );
      }
    });

    await channel.initialize({ cwd: "/repo" });
    await channel.shutdown();

    expect(shutdownReceived).toBe(true);
    expect(channel.isAlive()).toBe(false);
    expect(channel.getStatus()).toBe("closed");
  });

  it("handles unexpected process exit and marks channel dead", async () => {
    const mock = createMockProcess();
    const spawnSpy = vi.fn().mockReturnValue(mock.child);
    const processSpawn: ProcessSpawnPort = spawnSpy as unknown as ProcessSpawnPort;

    const channel = new DshSdkChannel({ processSpawn });

    mock.stdin.on("data", (chunk: Buffer) => {
      const frame = parseFrame(chunk);
      if (frame.method === "initialize") {
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: { serverInfo: { name: "dsh-sdk", version: "1.0" } }
          }) + "\n"
        );
      }
    });

    await channel.initialize({ cwd: "/repo" });
    expect(channel.isAlive()).toBe(true);

    mock.emitter.emit("close", 137);

    expect(channel.isAlive()).toBe(false);
    expect(channel.exitCode).toBe(137);

    await expect(channel.prompt({ sessionId: "s1", text: "hi" })).rejects.toThrow();
  });

  it("supports re-initializing provider and model on a running channel", async () => {
    const mock = createMockProcess();
    const spawnSpy = vi.fn().mockReturnValue(mock.child);
    const processSpawn: ProcessSpawnPort = spawnSpy as unknown as ProcessSpawnPort;

    const channel = new DshSdkChannel({ processSpawn });
    const receivedInitParams: Array<Record<string, unknown> | undefined> = [];

    mock.stdin.on("data", (chunk: Buffer) => {
      const frame = parseFrame(chunk);
      if (frame.method === "initialize") {
        receivedInitParams.push(frame.params);
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: { serverInfo: { name: "dsh-sdk", version: "1.0" } }
          }) + "\n"
        );
      } else if (frame.method === "shutdown") {
        mock.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: {}
          }) + "\n"
        );
      }
    });

    // First init: local implementer
    await channel.initialize({
      cwd: "/repo",
      provider: "lmstudio",
      model: "pairflow-implementer"
    });

    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(receivedInitParams[0]).toMatchObject({
      cwd: "/repo",
      provider: "lmstudio",
      model: "pairflow-implementer"
    });

    // Re-init: switch to deepseek-flash for reviewer without respawning process
    await channel.initialize({
      cwd: "/repo",
      provider: "deepseek-official",
      model: "deepseek-flash"
    });

    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(receivedInitParams[1]).toMatchObject({
      cwd: "/repo",
      provider: "deepseek-official",
      model: "deepseek-flash"
    });

    await channel.shutdown();
  });

  it("respawns child process on initialize if previous child process exited", async () => {
    let spawnCount = 0;
    let currentMock: MockProcessControls | null = null;

    const spawnSpy = vi.fn().mockImplementation(() => {
      spawnCount++;
      const mock = createMockProcess();
      currentMock = mock;

      mock.stdin.on("data", (chunk: Buffer) => {
        const frame = parseFrame(chunk);
        if (frame.method === "initialize") {
          mock.stdout.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: frame.id,
              result: { serverInfo: { name: "dsh-sdk", version: "1.0" } }
            }) + "\n"
          );
        }
      });

      return mock.child;
    });

    const channel = new DshSdkChannel({
      processSpawn: spawnSpy as unknown as ProcessSpawnPort
    });

    await channel.initialize({ cwd: "/workspace" });
    expect(spawnCount).toBe(1);

    // Verify NODE_OPTIONS in spawn call
    const firstCallArgs = spawnSpy.mock.calls[0] as unknown[];
    const spawnOptions = firstCallArgs[2] as { env?: { NODE_OPTIONS?: string } } | undefined;
    expect(spawnOptions?.env?.NODE_OPTIONS).toContain("--max-old-space-size=8192");

    // Simulate child process unexpected close
    currentMock!.emitter.emit("close", 1);
    expect(channel.isAlive()).toBe(false);

    // Re-initialize should now cleanly spawn a fresh child
    await channel.initialize({ cwd: "/workspace" });
    expect(spawnCount).toBe(2);
    expect(channel.isAlive()).toBe(true);
  });

  it("times out on idle inactivity but stays alive when activity is emitted", async () => {
    let currentMock: MockProcessControls | null = null;
    let pendingWaitFrameId: string | number | null = null;

    const spawnSpy = vi.fn().mockImplementation(() => {
      const mock = createMockProcess();
      currentMock = mock;

      mock.stdin.on("data", (chunk: Buffer) => {
        const frame = parseFrame(chunk);
        if (frame.method === "initialize") {
          mock.stdout.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: frame.id,
              result: { serverInfo: { name: "dsh-sdk", version: "1.0" } }
            }) + "\n"
          );
        } else if (frame.method === "session/wait") {
          pendingWaitFrameId = frame.id ?? null;
          // Hold the wait open
        }
      });

      return mock.child;
    });

    const channel = new DshSdkChannel({
      processSpawn: spawnSpy as unknown as ProcessSpawnPort,
      defaultIdleTimeoutMs: 50 // 50ms idle timeout for test
    });

    await channel.initialize({ cwd: "/workspace" });

    // Test: times out when no activity happens within idle timeout
    await expect(channel.wait("s1")).rejects.toThrow(/DSH_IDLE_TIMEOUT/);

    // Test: stays alive when activity happens
    let resolved = false;
    const waitPromise = channel.wait("s2", { idleTimeoutMs: 100 }).then(() => {
      resolved = true;
    });

    // Send activity chunks before idleTimeout expires
    setTimeout(() => {
      currentMock!.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session.event",
          params: { sessionId: "s2", event: { type: "thought" } }
        }) + "\n"
      );
    }, 40);

    setTimeout(() => {
      // Resolve the wait from mock server
      if (pendingWaitFrameId !== null) {
        currentMock!.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: pendingWaitFrameId,
            result: {}
          }) + "\n"
        );
      }
    }, 80);

    await waitPromise;
    expect(resolved).toBe(true);
  });
});
