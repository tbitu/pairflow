import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import {
  JsonRpcAbortError,
  JsonRpcResponseError,
  JsonRpcStdioClient,
  JsonRpcStreamClosedError,
  JsonRpcTimeoutError
} from "../../../../../src/v11/infrastructure/channel/jsonrpc/jsonRpcStdioClient.js";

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

describe("JsonRpcStdioClient", () => {
  it("sends requests and receives results over stream", async () => {
    const input = new PassThrough();
    const output = new PassThrough();

    const client = new JsonRpcStdioClient(input, output);
    client.start();

    // Listen on output stream to act as the server
    output.on("data", (chunk: Buffer) => {
      const frame = parseFrame(chunk);
      if (frame.method === "ping") {
        input.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: { pong: true }
          }) + "\n"
        );
      }
    });

    const result = await client.request<{ pong: boolean }>("ping", { foo: "bar" });
    expect(result).toEqual({ pong: true });

    client.close();
  });

  it("handles error responses from server as JsonRpcResponseError", async () => {
    const input = new PassThrough();
    const output = new PassThrough();

    const client = new JsonRpcStdioClient(input, output);
    client.start();

    output.on("data", (chunk: Buffer) => {
      const frame = parseFrame(chunk);
      input.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: frame.id,
          error: {
            code: -32602,
            message: "Invalid params",
            data: { detail: "missing field" }
          }
        }) + "\n"
      );
    });

    await expect(client.request("testMethod")).rejects.toThrow(JsonRpcResponseError);

    try {
      await client.request("testMethod");
    } catch (err) {
      const rpcErr = err as JsonRpcResponseError;
      expect(rpcErr.code).toBe(-32602);
      expect(rpcErr.message).toBe("Invalid params");
      expect(rpcErr.data).toEqual({ detail: "missing field" });
    }

    client.close();
  });

  it("receives server notifications and invokes registered listeners", async () => {
    const input = new PassThrough();
    const output = new PassThrough();

    const client = new JsonRpcStdioClient(input, output);
    client.start();

    const notifications: Array<{ method: string; params: unknown }> = [];
    client.onNotification((method, params) => {
      notifications.push({ method, params });
    });

    // Server sends notification frame
    input.write(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session.status",
        params: { sessionId: "s1", status: "running" }
      }) + "\n"
    );

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(notifications).toEqual([
      {
        method: "session.status",
        params: { sessionId: "s1", status: "running" }
      }
    ]);

    client.close();
  });

  it("safely ignores malformed lines and continues reading", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const onMalformedLine = vi.fn();

    const client = new JsonRpcStdioClient(input, output, { onMalformedLine });
    client.start();

    output.on("data", (chunk: Buffer) => {
      const raw = chunk.toString("utf-8");
      if (raw.includes('"method":"echo"')) {
        const frame = parseFrame(chunk);
        input.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: "ok"
          }) + "\n"
        );
      }
    });

    // Write corrupted chunks
    input.write("this is completely invalid json\n");
    input.write("{\n"); // invalid json

    expect(onMalformedLine).toHaveBeenCalledTimes(2);

    const result = await client.request("echo");
    expect(result).toBe("ok");

    client.close();
  });

  it("rejects pending requests when the input stream closes", async () => {
    const input = new PassThrough();
    const output = new PassThrough();

    const client = new JsonRpcStdioClient(input, output);
    client.start();

    const pendingPromise = client.request("slow_method");
    input.end();

    await expect(pendingPromise).rejects.toThrow(JsonRpcStreamClosedError);
  });

  it("times out pending requests when timeoutMs is exceeded", async () => {
    const input = new PassThrough();
    const output = new PassThrough();

    const client = new JsonRpcStdioClient(input, output);
    client.start();

    await expect(
      client.request("never_answers", {}, { timeoutMs: 30 })
    ).rejects.toThrow(JsonRpcTimeoutError);

    client.close();
  });

  it("aborts pending requests when AbortSignal fires", async () => {
    const input = new PassThrough();
    const output = new PassThrough();

    const client = new JsonRpcStdioClient(input, output);
    client.start();

    const controller = new AbortController();
    const promise = client.request("abortable", {}, { signal: controller.signal });

    controller.abort(new Error("User cancelled turn"));

    await expect(promise).rejects.toThrow(JsonRpcAbortError);

    client.close();
  });

  it("answers incoming requests from peer when handler is registered", async () => {
    const input = new PassThrough();
    const output = new PassThrough();

    const client = new JsonRpcStdioClient(input, output);
    client.onRequest("greet", (params) => {
      const name = (params as { name?: string } | undefined)?.name ?? "world";
      return Promise.resolve({ greeting: `Hello, ${name}!` });
    });
    client.start();

    const responses: string[] = [];
    output.on("data", (chunk: Buffer) => {
      responses.push(chunk.toString("utf-8").trim());
    });

    // Send request into input
    input.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 42,
        method: "greet",
        params: { name: "Antigravity" }
      }) + "\n"
    );

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(responses.length).toBe(1);
    expect(JSON.parse(responses[0]!)).toEqual({
      jsonrpc: "2.0",
      id: 42,
      result: { greeting: "Hello, Antigravity!" }
    });

    client.close();
  });
});
