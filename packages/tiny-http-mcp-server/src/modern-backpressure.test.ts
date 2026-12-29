import { Readable, Writable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { expect, it, vi } from "vitest";
import { createServer, defineSchema, StreamableHttpTransport } from "./index.js";

it.each([undefined, 4])("only bounds modern SSE buffering with a configured limit: %s", async (maxStreamBufferBytes) => {
  const server = createServer({ name: "buffer", version: "1" })
    .tool("hello", "Hello", defineSchema({}), () => "hello");
  const transport = new StreamableHttpTransport(server, { maxStreamBufferBytes });
  const request = Object.assign(Readable.from([JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name: "hello", _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {}
      }
    }
  })]), {
    method: "POST", url: "/mcp", socket: {}, headers: {
      host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "hello"
    }
  }) as IncomingMessage;
  const frames: string[] = [];
  const response = Object.assign(new Writable({ write(chunk, _encoding, callback) {
    frames.push(chunk.toString()); callback();
  } }), { writeHead: vi.fn(), flushHeaders: vi.fn(), statusCode: 200 }) as unknown as ServerResponse;
  Object.defineProperty(response, "writableLength", { value: 1024 * 1024 + 1 });
  try {
    await transport.handleRequest(request, response);
    expect(frames).toHaveLength(maxStreamBufferBytes === undefined ? 1 : 0);
    if (maxStreamBufferBytes === undefined) expect(frames[0]).toContain("hello");
    else expect(response.destroyed).toBe(true);
  } finally { response.destroy(); await transport.close(); }
});

it("rejects an oversized modern frame before writing and releases subscription capacity", async () => {
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {}
  };
  const server = createServer({ name: "backpressure", version: "1", maxActiveRequests: 1 });
  const transport = new StreamableHttpTransport(server, { maxResponseBytes: 4 });
  const request = Object.assign(
    Readable.from([
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "subscriptions/listen",
        params: { _meta, notifications: { toolsListChanged: true } }
      })
    ]),
    {
      method: "POST",
      url: "/mcp",
      headers: {
        host: "localhost",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "subscriptions/listen"
      },
      socket: {}
    }
  ) as IncomingMessage;
  const frames: string[] = [];
  let release: (() => void) | undefined;
  const response = Object.assign(
    new Writable({
      write(chunk, _encoding, callback) {
        frames.push(chunk.toString());
        release = callback;
      }
    }),
    {
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      statusCode: 200
    }
  ) as unknown as ServerResponse;
  const handled = transport.handleRequest(request, response);
  try {
    await setImmediate();
    expect(frames).toHaveLength(0);
    expect(response.writableLength).toBeLessThanOrEqual(4);
    await server.notifyToolsChanged();
    await handled;
    expect(response.destroyed).toBe(true);
    expect(frames).toHaveLength(0);
    expect(await server.handleMessage("tools/list", { _meta }, { requestId: 2 })).toHaveProperty(
      "result"
    );
  } finally {
    release?.();
    response.destroy();
    await transport.close();
    await handled;
  }
});
