import { expect, it, vi } from "vitest";
import { McpClient, JsonRpcMessageLayer, createInMemoryTransportPair, serializeJsonRpcMessage } from "./internal.js";

let deep: unknown = "leaf";
for (let i = 0; i < 48; i++) deep = { nested: [deep] };
const values = [
  ["large array", Array.from({ length: 10001 }, (_, i) => i)],
  ["wide object", Object.fromEntries(Array.from({ length: 10001 }, (_, i) => [String(i), i]))],
  ["deep object", deep],
] as const;

it.each(values)("preserves valid JSON in requests, replies and notifications: %s", async (_, value) => {
  const params = JSON.parse(JSON.stringify(value));
  expect(JSON.parse(serializeJsonRpcMessage({ jsonrpc: "2.0", id: 1, method: "echo", params })).params).toEqual(params);
  expect(JSON.parse(serializeJsonRpcMessage({ jsonrpc: "2.0", id: 1, result: params })).result).toEqual(params);
  const { clientTransport, serverTransport } = createInMemoryTransportPair();
  const client = new JsonRpcMessageLayer(clientTransport.readable, clientTransport.writable);
  const server = new JsonRpcMessageLayer(serverTransport.readable, serverTransport.writable);
  const notification = Promise.withResolvers<unknown>();
  server.onRequest("echo", value => value);
  server.onNotification("notification", value => notification.resolve(value));
  try {
    await expect(client.sendRequest("echo", params)).resolves.toEqual(params);
    client.sendNotification("notification", params);
    await expect(notification.promise).resolves.toEqual(params);
  } finally { client.dispose(); server.dispose(); clientTransport.dispose(); }
});

const cycle: Record<string, unknown> = {}; cycle.self = cycle;
it.each([cycle, { bigint: 1n }, { values: [...Array(10001).fill(null), () => 1] }])("still rejects non-JSON values", async params => {
  const { clientTransport } = createInMemoryTransportPair();
  const client = new JsonRpcMessageLayer(clientTransport.readable, clientTransport.writable);
  try {
    expect(() => serializeJsonRpcMessage({ jsonrpc: "2.0", id: 1, result: params })).toThrow("JSON values");
    expect(() => client.sendNotification("notification", params)).toThrow("JSON values");
    await expect(client.sendRequest("echo", params)).rejects.toThrow("JSON values");
  } finally { client.dispose(); clientTransport.dispose(); }
});

it("passes large arguments through the public client", async () => {
  const { clientTransport, serverTransport } = createInMemoryTransportPair();
  const server = new JsonRpcMessageLayer(serverTransport.readable, serverTransport.writable);
  server.onRequest("initialize", () => ({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } }));
  server.onRequest("tools/call", params => ({ content: [{ type: "text", text: String((params as { arguments: { values: number[] } }).arguments.values.length) }] }));
  const client = new McpClient({ clientInfo: { name: "test", version: "1" } });
  try {
    await client.connect(clientTransport);
    await expect(client.callTool({ name: "echo", arguments: { values: Array(50000).fill(1e20) } })).resolves.toEqual({ content: [{ type: "text", text: "50000" }] });
  } finally { await client.close(); server.dispose(); clientTransport.dispose(); }
});

it("releases request capacity after native JSON serialization fails", async () => {
  const { clientTransport, serverTransport } = createInMemoryTransportPair();
  const client = new JsonRpcMessageLayer(clientTransport.readable, clientTransport.writable, 1000, undefined, 1);
  const server = new JsonRpcMessageLayer(serverTransport.readable, serverTransport.writable);
  server.onRequest("echo", value => value);
  const error = new RangeError("fixture serialization failure");
  const stringify = vi.spyOn(JSON, "stringify").mockImplementationOnce(() => { throw error; });
  try {
    const failed = client.sendRequest("echo", { first: true });
    stringify.mockRestore();
    await expect(failed).rejects.toBe(error);
    await expect(client.sendRequest("echo", { ok: true })).resolves.toEqual({ ok: true });
  } finally { stringify.mockRestore(); client.dispose(); server.dispose(); clientTransport.dispose(); }
});
