import { PassThrough, Readable } from "node:stream";
import { expect, it } from "vitest";
import { JsonRpcMessageLayer, McpClient, createInMemoryTransportPair, readLines } from "./internal.js";

it("reevaluates the active byte limit between coalesced lines", async () => {
  let limit = 8;
  const lines = readLines(Readable.from(["12345678\n12345\n"]), () => limit);
  await expect(lines.next()).resolves.toEqual({ value: "12345678", done: false });
  limit = 4;
  await expect(lines.next()).rejects.toThrow("byte limit");
});

it("enforces a lowered limit on an incomplete line before its newline arrives", async () => {
  let limit = 8;
  const source = Readable.from((async function* () {
    yield "1234";
    limit = 4;
    yield "5";
    throw new Error("reader continued past its limit");
  })());
  await expect(collect(readLines(source, () => limit))).rejects.toThrow("exceeded (4 bytes)");
});

it("supports larger replies temporarily without weakening later or idle limits", async () => {
  let limit = 64;
  const input = new PassThrough(), output = new PassThrough();
  const failed = Promise.withResolvers<Error>();
  const client = new JsonRpcMessageLayer(input, output, 30_000, undefined, 128, () => limit, failed.resolve);
  try {
    limit = 512;
    const call = client.sendRequest("automations/lifecycle", {}, { timeoutMs: null });
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "x".repeat(300) }) + "\n");
    await expect(call).resolves.toHaveLength(300);
    limit = 64;
    input.write("x".repeat(65));
    await expect(failed.promise).resolves.toMatchObject({ message: "JSON-RPC peer protocol error" });
    expect(() => client.sendRequest("ping")).toThrow("peer protocol error");
  } finally { client.dispose(); input.destroy(); output.destroy(); }
});

it("rejects a dynamic limit that becomes invalid after a valid line", async () => {
  let limit = 4;
  const lines = readLines(Readable.from(["1234\n5\n"]), () => limit);
  await expect(lines.next()).resolves.toEqual({ value: "1234", done: false });
  limit = 0;
  await expect(lines.next()).rejects.toThrow("positive safe integer");
});

async function collect(stream: AsyncIterable<string>): Promise<string[]> {
  const lines: string[] = []; for await (const line of stream) lines.push(line); return lines;
}
it.each([{ chunks: ["12345"] }, { chunks: ["12", "345"] }, { chunks: ["12345\n"] }, { chunks: ["🦊x"] }])("bounds complete and incomplete UTF-8 lines: $chunks", async ({ chunks }) => {
  await expect(collect(readLines(Readable.from(chunks), 4))).rejects.toThrow("byte limit");
});

it("applies the limit independently to coalesced frames", async () => {
  await expect(collect(readLines(Readable.from(["1234\n🦊\n1234\n"]), 4))).resolves.toEqual(["1234", "🦊", "1234"]);
});

it("rejects invalid UTF-8 instead of replacing it in a protocol value", async () => {
  await expect(collect(readLines(Readable.from([Buffer.from([0xc3, 0x28])])))).rejects.toThrow();
});

it.each([0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid line limits: %s", async (limit) => {
  await expect(collect(readLines(Readable.from([]), limit))).rejects.toThrow("positive safe integer");
});

it("decodes UTF-8 points split across byte chunks at the exact limit", async () => {
  const bytes = Buffer.from("🦊\n");
  await expect(collect(readLines(Readable.from([bytes.subarray(0, 2), bytes.subarray(2)]), 4))).resolves.toEqual(["🦊"]);
});

it("fails pending exchanges promptly when byte input is invalid UTF-8", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const layer = new JsonRpcMessageLayer(input, output);
  const request = layer.sendRequest("tools/list", {}, { timeoutMs: null });
  const observed = expect(request).rejects.toThrow();
  try {
    input.write(Buffer.from([0xc3, 0x28]));
    await observed;
    expect(input.destroyed).toBe(true);
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it.each([undefined, 17 * 1024 * 1024])("uses the message layer byte limit %s for large replies", async (limit) => {
  const input = new PassThrough();
  const output = new PassThrough();
  const layer = new JsonRpcMessageLayer(input, output, 30_000, undefined, 128, limit);
  const result = "x".repeat(16 * 1024 * 1024);
  const request = layer.sendRequest("automations/lifecycle", {}, { timeoutMs: null });
  const observed = limit === undefined
    ? expect(request).rejects.toThrow("byte limit")
    : expect(request).resolves.toBe(result);
  try {
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result }) + "\n");
    await observed;
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it.each([false, true])("enforces configured UTF-8 reply boundaries with split=%s", async (split) => {
  const input = new PassThrough();
  const output = new PassThrough();
  const wire = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "🦊" }));
  const layer = new JsonRpcMessageLayer(input, output, 30_000, undefined, 128, wire.length - 1);
  const request = layer.sendRequest("ping", {}, { timeoutMs: null });
  const observed = expect(request).rejects.toThrow("byte limit");
  try {
    if (split) {
      const boundary = wire.indexOf(Buffer.from("🦊")) + 2;
      input.write(wire.subarray(0, boundary)); input.write(wire.subarray(boundary));
    }
    else input.write(Buffer.concat([wire, Buffer.from("\n")]));
    await observed;
    expect(input.destroyed).toBe(true);
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it.each([0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects an invalid message layer byte limit %s", (limit) => {
  const input = new PassThrough();
  const output = new PassThrough();
  try {
    expect(() => new JsonRpcMessageLayer(input, output, 30_000, undefined, 128, limit))
      .toThrow("maxMessageBytes must be a positive safe integer");
  } finally { input.destroy(); output.destroy(); }
});

it.each([256, 1024])("passes the client message byte limit %s to initialization", async (maxMessageBytes) => {
  const { clientTransport, serverTransport } = createInMemoryTransportPair();
  const server = new JsonRpcMessageLayer(serverTransport.readable, serverTransport.writable);
  server.onRequest("initialize", () => ({
    protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "large-reply", version: "1" },
    instructions: "x".repeat(300)
  }));
  const client = new McpClient({ clientInfo: { name: "test", version: "1" }, maxMessageBytes });
  try {
    const connection = client.connect(clientTransport);
    if (maxMessageBytes === 256) await expect(connection).rejects.toThrow("byte limit");
    else await expect(connection).resolves.toMatchObject({ serverInfo: { name: "large-reply" } });
  } finally { await client.close(); server.dispose(); clientTransport.dispose(); }
});

it("accepts coalesced replies independently at the exact UTF-8 byte limit", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const first = JSON.stringify({ jsonrpc: "2.0", id: 1, result: "🦊" });
  const second = JSON.stringify({ jsonrpc: "2.0", id: 2, result: "🦊" });
  const layer = new JsonRpcMessageLayer(input, output, 30_000, undefined, 128, Buffer.byteLength(first));
  const requests = [layer.sendRequest("ping"), layer.sendRequest("ping")];
  try {
    input.write(first + "\n" + second + "\n");
    await expect(Promise.all(requests)).resolves.toEqual(["🦊", "🦊"]);
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it("keeps the public client getter live after initialization", async () => {
  let limit = 1024;
  const { clientTransport, serverTransport } = createInMemoryTransportPair();
  const server = new JsonRpcMessageLayer(serverTransport.readable, serverTransport.writable);
  server.onRequest("initialize", () => ({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } }));
  server.onRequest("tools/list", () => ({ tools: [{ name: "test", description: "x".repeat(300), inputSchema: { type: "object" } }] }));
  const client = new McpClient({ clientInfo: { name: "test", version: "1" }, maxMessageBytes: () => limit });
  try {
    await client.connect(clientTransport);
    limit = 64;
    await expect(client.listTools()).rejects.toThrow("byte limit");
  } finally { await client.close(); server.dispose(); clientTransport.dispose(); }
});

it.each([
  ["result", "partial"], ["error", "partial"], ["result", "complete"], ["error", "complete"],
])("restores the idle limit after a %s before a coalesced %s line", async (kind, tail) => {
  const input = new PassThrough(), output = new PassThrough();
  const methods: string[][] = [], writes: string[] = [];
  output.on("data", bytes => writes.push(bytes.toString()));
  const failure = Promise.withResolvers<Error>();
  const layer = new JsonRpcMessageLayer(input, output, 30_000, undefined, 128, (pending = []) => {
    methods.push([...pending]);
    return pending.includes("automations/lifecycle") ? 1024 : 64;
  }, failure.resolve);
  try {
    const first = layer.sendRequest("automations/lifecycle");
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "x".repeat(300) }) + "\n");
    await expect(first).resolves.toHaveLength(300);
    const second = layer.sendRequest("automations/lifecycle").catch(() => undefined);
    const reply = kind === "result" ? { result: {} } : { error: { code: -32602, message: "bad" } };
    const next = tail === "partial" ? "x".repeat(65) : JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: "x".repeat(300) }) + "\n";
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 2, ...reply }) + "\n" + next);
    await expect(failure.promise).resolves.toMatchObject({ message: "JSON-RPC peer protocol error" });
    await second;
    expect(methods).toContainEqual(["automations/lifecycle"]);
    expect(methods.at(-1)).toEqual([]);
    expect(writes).toHaveLength(2);
    expect(() => layer.sendRequest("ping")).toThrow("peer protocol error");
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it("keeps the larger bound until the last matching concurrent request settles", async () => {
  const input = new PassThrough(), output = new PassThrough(), methods: string[][] = [];
  const layer = new JsonRpcMessageLayer(input, output, 30_000, undefined, 128, (pending = []) => {
    methods.push([...pending]);
    return pending.includes("large") ? 1024 : 64;
  });
  try {
    const requests = [layer.sendRequest("large"), layer.sendRequest("ping"), layer.sendRequest("large")];
    input.write('{"jsonrpc":"2.0","id":1,"result":{}}\n{"jsonrpc":"2.0","id":2,"result":{}}\n' + JSON.stringify({ jsonrpc: "2.0", id: 3, result: "x".repeat(300) }) + "\n");
    expect((await Promise.all(requests))[2]).toHaveLength(300);
    expect(methods).toContainEqual(["large", "ping", "large"]);
    expect(methods).toContainEqual(["ping", "large"]);
    expect(methods).toContainEqual(["large"]);
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it("removes a cancelled request before evaluating the next fragment limit", async () => {
  const input = new PassThrough(), output = new PassThrough(), controller = new AbortController();
  const failure = Promise.withResolvers<Error>();
  const methods: string[][] = [];
  const layer = new JsonRpcMessageLayer(input, output, 30_000, undefined, 128, (pending = []) => {
    methods.push([...pending]);
    return pending.includes("large") ? 1024 : 64;
  }, failure.resolve);
  try {
    const cancelled = layer.sendRequest("large", {}, { signal: controller.signal }).catch(error => error);
    input.write("x".repeat(32));
    await new Promise(resolve => setImmediate(resolve));
    expect(methods).toContainEqual(["large"]);
    controller.abort(Error("cancelled")); expect(await cancelled).toMatchObject({ message: "cancelled" });
    input.write("x".repeat(33));
    await expect(failure.promise).resolves.toMatchObject({ message: "JSON-RPC peer protocol error" });
    expect(methods.at(-1)).toEqual([]);
  } finally { layer.dispose(); input.destroy(); output.destroy(); }
});

it("exposes pending methods to the public client byte-limit callback", async () => {
  const { clientTransport, serverTransport } = createInMemoryTransportPair();
  const server = new JsonRpcMessageLayer(serverTransport.readable, serverTransport.writable);
  server.onRequest("initialize", () => ({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" }, instructions: "x".repeat(300) }));
  server.onRequest("tools/list", () => ({ tools: [] }));
  const methods: string[][] = [];
  const client = new McpClient({ clientInfo: { name: "test", version: "1" }, maxMessageBytes: (pending = []) => {
    methods.push([...pending]);
    return pending.includes("initialize") ? 1024 : 128;
  } });
  try {
    await client.connect(clientTransport);
    await expect(client.listTools()).resolves.toEqual({ tools: [] });
    expect(methods).toContainEqual(["initialize"]);
    expect(methods).toContainEqual(["tools/list"]);
  } finally { await client.close(); server.dispose(); clientTransport.dispose(); }
});
