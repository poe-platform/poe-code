import "../vitest.setup.js";
import { expect, it, vi } from "vitest";
import { createHttpServer } from "./index.js";

it.each([
  { protocolVersion: "2025-03-26", requestId: 0 },
  { protocolVersion: "2025-03-26", requestId: "0" },
  { protocolVersion: "2025-11-25", requestId: 0 },
  { protocolVersion: "2025-11-25", requestId: "0" }
])(
  "cancels only the matching request in its legacy session: %j",
  async ({ protocolVersion, requestId }) => {
    const server = createHttpServer({
      name: "cancellation",
      version: "1",
      enableJsonResponse: true
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const signals: AbortSignal[] = [];
    server.registerTool(
      { name: "held", description: "Wait for release", inputSchema: { type: "object" } },
      async (_args, context) => {
        signals.push(context.signal);
        await gate;
        return "done";
      }
    );
    const handle = await server.listenHttp();
    const send = (body: Record<string, unknown>, sessionId?: string) =>
      fetch(handle.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": protocolVersion,
          ...(sessionId === undefined ? {} : { "Mcp-Session-Id": sessionId })
        },
        body: JSON.stringify({ jsonrpc: "2.0", ...body })
      });
    const initialize = async () => {
      const response = await send({
        id: "init",
        method: "initialize",
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: "test", version: "1" }
        }
      });
      expect(response.status).toBe(200);
      const sessionId = response.headers.get("mcp-session-id")!;
      expect(sessionId).toBeTruthy();
      await response.text();
      const ready = await send({ method: "notifications/initialized" }, sessionId);
      expect(ready.status).toBe(202);
      await ready.text();
      return sessionId;
    };
    const calls: Promise<Response>[] = [];
    try {
      const first = await initialize();
      const second = await initialize();
      const call = { id: requestId, method: "tools/call", params: { name: "held", arguments: {} } };
      calls.push(send(call, first));
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      calls.push(send(call, second));
      await vi.waitFor(() => expect(signals).toHaveLength(2));

      const cancel = async (id: string | number) => {
        const response = await send(
          { method: "notifications/cancelled", params: { requestId: id } },
          first
        );
        expect(response.status).toBe(202);
        await response.text();
      };
      await cancel(typeof requestId === "number" ? String(requestId) : Number(requestId));
      expect(signals.map((signal) => signal.aborted)).toEqual([false, false]);
      await cancel(requestId);
      expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
      const cancelled = await calls[0];
      expect(cancelled.status).toBe(202);
      await cancelled.text();

      const deleted = await fetch(handle.url, {
        method: "DELETE",
        headers: { "Mcp-Session-Id": second, "MCP-Protocol-Version": protocolVersion }
      });
      expect(deleted.status).toBe(204);
      expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
      const closed = await calls[1];
      expect(closed.status).toBe(202);
      await closed.text();

      release();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(await (await send(call, first)).json()).toMatchObject({
        id: requestId,
        result: { content: [{ text: "done" }] }
      });
    } finally {
      release();
      await Promise.all(
        calls.map(async (call) => {
          const response = await call;
          if (!response.bodyUsed) await response.text();
        })
      );
      await handle.close();
    }
  }
);

it("keeps legacy stateless request IDs independent across clients", async () => {
  const server = createHttpServer({
    name: "stateless",
    version: "1",
    enableJsonResponse: true,
    sessionIdGenerator: undefined
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const signals: AbortSignal[] = [];
  server.registerTool(
    { name: "held", description: "Wait for release", inputSchema: { type: "object" } },
    async (_args, context) => {
      signals.push(context.signal);
      await gate;
      return "done";
    }
  );
  const handle = await server.listenHttp();
  const send = (body: Record<string, unknown>) =>
    fetch(handle.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream"
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...body })
    });
  const calls: Promise<Response>[] = [];
  try {
    const initial = await send({
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test", version: "1" }
      }
    });
    expect(initial.status).toBe(200);
    expect(initial.headers.get("mcp-session-id")).toBeNull();
    await initial.text();
    const call = { id: 1, method: "tools/call", params: { name: "held", arguments: {} } };
    calls.push(send(call));
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    calls.push(send(call));
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    const cancelled = await send({ method: "notifications/cancelled", params: { requestId: 1 } });
    expect(cancelled.status).toBe(202);
    await cancelled.text();
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false]);
    release();
    for (const call of calls)
      expect(await (await call).json()).toMatchObject({
        id: 1,
        result: { content: [{ text: "done" }] }
      });
  } finally {
    release();
    await Promise.all(
      calls.map(async (call) => {
        const response = await call;
        if (!response.bodyUsed) await response.text();
      })
    );
    await handle.close();
  }
});
