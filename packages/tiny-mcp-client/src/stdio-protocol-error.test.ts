import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { JsonRpcMessageLayer, McpClient, createInMemoryTransportPair } from "./internal.js";

it.each([
  ["invalid JSON", "secret-not-json\n"],
  ["empty batch", "[]\n"],
  ["invalid response", '{"jsonrpc":"2.0","id":1,"result":{},"error":{"code":1,"message":"secret"}}\n'],
  ["mixed request/result", '{"jsonrpc":"2.0","id":1,"method":"ping","result":{}}\n'],
  ["mixed request/error", '{"jsonrpc":"2.0","id":1,"method":"ping","error":{"code":1,"message":"bad"}}\n'],
  ["mixed notification/result", '{"jsonrpc":"2.0","method":"ping","result":null}\n'],
  ["mixed notification/error", '{"jsonrpc":"2.0","method":"ping","error":null}\n'],
  ["unmatched response", '{"jsonrpc":"2.0","id":999,"result":"secret"}\n'],
  ["invalid UTF-8", Buffer.from([0xc3, 0x28, 10])],
  ["oversized line", "s".repeat(1025)],
])("terminates on %s before replying or accepting another call", async (_, wire) => {
  const input = new PassThrough(), output = new PassThrough();
  const errors: Error[] = [], writes: string[] = [];
  output.on("data", bytes => writes.push(bytes.toString()));
  const layer = new JsonRpcMessageLayer(input, output, 100, undefined, 128, 1024, error => errors.push(error));
  const handler = vi.fn(() => ({}));
  layer.onRequest("ping", handler);
  layer.onNotification("ping", handler);
  try {
    const pending = layer.sendRequest("tools/call");
    const failed = expect(pending).rejects.toThrow("JSON-RPC peer protocol error");
    input.write(wire);
    await failed;
    expect(handler).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toBe("JSON-RPC peer protocol error");
    expect(writes).toHaveLength(1); // The original call, no parse-error reply.
    expect(() => layer.sendRequest("tools/list")).toThrow(errors[0]);
    expect(writes).toHaveLength(1);
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it("reports an unsolicited idle reply once and stops consuming coalesced messages", async () => {
  const input = new PassThrough(), output = new PassThrough(), onProtocolError = vi.fn();
  const writes: string[] = [];
  output.on("data", bytes => writes.push(bytes.toString()));
  const layer = new JsonRpcMessageLayer(input, output, 100, undefined, 128, 1024, onProtocolError);
  layer.onRequest("ping", () => ({}));
  try {
    input.write('{"jsonrpc":"2.0","id":4,"result":{}}\n{"jsonrpc":"2.0","id":5,"method":"ping"}\n');
    await vi.waitFor(() => expect(onProtocolError).toHaveBeenCalledOnce());
    expect(() => layer.sendRequest("ping")).toThrow("peer protocol error");
    expect(onProtocolError).toHaveBeenCalledOnce();
    expect(writes).toEqual([]);
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it.each(["invalid\n", Buffer.from([0xc3, 0x28]), "x".repeat(1025)])("preserves the protocol error when the callback throws for %s", async wire => {
  const input = new PassThrough(), output = new PassThrough();
  const callback = vi.fn(() => { throw Error("observer failed"); });
  const layer = new JsonRpcMessageLayer(input, output, 100, undefined, 128, 1024, callback);
  try {
    const failed = expect(layer.sendRequest("ping")).rejects.toThrow("peer protocol error");
    input.write(wire);
    await failed;
    expect(() => layer.sendRequest("ping")).toThrow("peer protocol error");
    expect(callback).toHaveBeenCalledOnce();
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it("keeps valid server requests and RPC error responses usable", async () => {
  const input = new PassThrough(), output = new PassThrough(), onProtocolError = vi.fn();
  const writes: any[] = [];
  output.on("data", bytes => writes.push(JSON.parse(bytes.toString())));
  const layer = new JsonRpcMessageLayer(input, output, 100, undefined, 128, 1024, onProtocolError);
  layer.onRequest("ping", () => ({}));
  try {
    const failed = expect(layer.sendRequest("tools/call")).rejects.toMatchObject({ code: -32602, message: "bad argument" });
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    input.write('{"jsonrpc":"2.0","id":2,"method":"roots/list"}\n');
    input.write('{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"bad argument"}}\n');
    await failed;
    await vi.waitFor(() => expect(writes).toHaveLength(3));
    expect(writes).toContainEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect(writes.find(value => value.id === 2)?.error.code).toBe(-32601);
    const next = layer.sendRequest("ping");
    input.write('{"jsonrpc":"2.0","id":2,"result":{}}\n');
    await expect(next).resolves.toEqual({});
    expect(onProtocolError).not.toHaveBeenCalled();
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it("preserves default parse-error replies and ignored late cancellation responses", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const writes: any[] = [];
  output.on("data", bytes => writes.push(JSON.parse(bytes.toString())));
  const layer = new JsonRpcMessageLayer(input, output, 100);
  try {
    const controller = new AbortController();
    const failed = expect(layer.sendRequest("tools/call", {}, { signal: controller.signal })).rejects.toThrow("cancelled");
    controller.abort(Error("cancelled")); await failed;
    input.write('{"jsonrpc":"2.0","id":1,"result":{}}\n');
    input.write("invalid\n");
    const next = layer.sendRequest("ping");
    input.write('{"jsonrpc":"2.0","id":2,"result":{}}\n');
    await expect(next).resolves.toEqual({});
    expect(writes.some(value => value.error?.code === -32700)).toBe(true);
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it("passes the client callback to initialization and closes the failed connection", async () => {
  const { clientTransport, serverTransport } = createInMemoryTransportPair();
  const onProtocolError = vi.fn();
  const client = new McpClient({ clientInfo: { name: "test", version: "1" }, requestTimeoutMs: 100, onProtocolError });
  try {
    const failed = expect(client.connect(clientTransport)).rejects.toThrow("peer protocol error");
    serverTransport.writable.write('{"jsonrpc":"2.0","id":999,"result":{}}\n');
    await failed;
    expect(onProtocolError).toHaveBeenCalledOnce();
    await expect(clientTransport.closed).resolves.toBeDefined();
  } finally { await client.close(); clientTransport.dispose(); }
});

it("preserves transport errors without reporting a protocol violation", async () => {
  const input = new PassThrough(), output = new PassThrough(), onProtocolError = vi.fn();
  const layer = new JsonRpcMessageLayer(input, output, 100, undefined, 128, 1024, onProtocolError);
  const error = Error("transport failed");
  try {
    const failed = expect(layer.sendRequest("ping")).rejects.toBe(error);
    input.destroy(error);
    await failed;
    expect(onProtocolError).not.toHaveBeenCalled();
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it("lets the callback close an initialized client on an idle protocol failure", async () => {
  const { clientTransport, serverTransport } = createInMemoryTransportPair();
  const server = new JsonRpcMessageLayer(serverTransport.readable, serverTransport.writable);
  server.onRequest("initialize", () => ({ protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "test", version: "1" } }));
  const onProtocolError = vi.fn(() => { void client.close(); });
  const client = new McpClient({ clientInfo: { name: "test", version: "1" }, onProtocolError });
  try {
    await client.connect(clientTransport);
    serverTransport.writable.write('{"jsonrpc":"2.0","id":999,"result":{}}\n');
    await vi.waitFor(() => expect(onProtocolError).toHaveBeenCalledOnce());
    await expect(clientTransport.closed).resolves.toBeDefined();
  } finally { await client.close(); server.dispose(); clientTransport.dispose(); }
});

it.each([
  { id: 1, result: {} },
  { id: 1, error: { code: 1, message: "bad" } },
  { result: null },
  { error: null },
])("rejects mixed envelopes in default mode without dispatching: %j", async fields => {
  const input = new PassThrough(), output = new PassThrough();
  const writes: any[] = [];
  output.on("data", bytes => writes.push(JSON.parse(bytes.toString())));
  const handler = vi.fn(() => ({}));
  const layer = new JsonRpcMessageLayer(input, output, 1000);
  layer.onRequest("ping", handler);
  layer.onNotification("ping", handler);
  try {
    const pending = layer.sendRequest("tools/call");
    input.write(JSON.stringify({ jsonrpc: "2.0", method: "ping", ...fields }) + "\n");
    input.write('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n');
    await expect(pending).resolves.toEqual({ ok: true });
    expect(handler).not.toHaveBeenCalled();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({ jsonrpc: "2.0", id: "id" in fields ? fields.id : null, error: { code: -32600 } });
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});
