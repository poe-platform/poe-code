import { PassThrough, Readable } from "node:stream";
import { expect, it } from "vitest";
import { JsonRpcMessageLayer, McpClient, createInMemoryTransportPair, readLines } from "./internal.js";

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
