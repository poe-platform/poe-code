import assert from "node:assert/strict";
import test from "node:test";
import { accessRemoteMcpResources, callRemoteMcpTool } from "safe-bash-command-mcp";

const server = { name: "echo", url: "https://example.test/mcp", transport: "http" as const, protocolVersion: "2025-03-26" as const };

test("bundled MCP rejects oversized direct requests before copying or serializing", async t => {
  const clone = t.mock.method(globalThis, "structuredClone");
  const stringify = t.mock.method(JSON, "stringify");
  const fetch = t.mock.fn(async () => { throw new Error("unexpected connection"); });
  const options = { maxInputBytes: 1, fetch };
  await assert.rejects(callRemoteMcpTool(server, { name: "echo", arguments: { text: "x".repeat(32) } }, options), /input byte limit/);
  await assert.rejects(accessRemoteMcpResources(server, { operation: "read", uri: "urn:" + "x".repeat(32) }, options), /input byte limit/);
  assert.equal(clone.mock.callCount(), 0);
  assert.equal(stringify.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test("bundled MCP dispatches an isolated tool request at its exact JSON byte limit", async () => {
  const request = { name: "echo", arguments: { nested: [['é😀"\\\n']] } };
  const expected = structuredClone(request);
  const maxInputBytes = new TextEncoder().encode(JSON.stringify(request)).byteLength;
  let dispatched: unknown;
  const pending = callRemoteMcpTool(server, request, { maxInputBytes, fetch: async (_url, init = {}) => {
    if (init.method !== "POST") return new Response(null, { status: 204 });
    const rpc = JSON.parse(String(init.body));
    if (rpc.id === undefined) return new Response(null, { status: 202 });
    if (rpc.method === "tools/call") dispatched = rpc.params;
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result: rpc.method === "initialize"
      ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "echo", version: "1" } }
      : { content: [] } });
  } });
  request.arguments.nested[0]![0] = "changed";
  await pending;
  assert.deepEqual(dispatched, expected);
});
