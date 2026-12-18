import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { HttpTransportFetch } from "tiny-mcp-client";
import { generateRemoteMcpArtifact, resolveRemoteMcpArtifact } from "./artifact.js";

const empty = { version: 1, servers: [] };
const text = 'é😀"\\\n\u0000\ud800';
const tool = { name: "echo", description: text, inputSchema: { type: "object" as const } };
const server = { name: "example", url: "https://example.test/mcp", protocolVersion: "2025-03-26" as const };
afterEach(() => vi.restoreAllMocks());

function remote(nextCursor?: string) {
  return vi.fn<HttpTransportFetch>(async (_url, init) => {
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const rpc = JSON.parse(String(init.body));
    if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result: rpc.method === "initialize"
      ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } }
      : { tools: [tool], ...(nextCursor === undefined ? {} : { nextCursor }) } });
  });
}

it("rejects the empty registry before serialization or hashing at a one-byte ceiling", async () => {
  const stringify = vi.spyOn(JSON, "stringify"), encode = vi.spyOn(TextEncoder.prototype, "encode");
  const digest = vi.spyOn(crypto.subtle, "digest");
  await expect(generateRemoteMcpArtifact(empty, { maxArtifactBytes: 1 })).rejects.toThrow("MCP artifact byte limit exceeded");
  expect(digest).not.toHaveBeenCalled();
  expect(encode).not.toHaveBeenCalled();
  expect(stringify.mock.calls.some(([value]) => value !== null && typeof value === "object")).toBe(false);
});

it.each(["empty", "provided", "discovered"])("admits exact JSON/module bytes before hashing: %s", async kind => {
  const configuration = kind === "empty" ? empty : { version: 1, servers: [{ ...server, ...(kind === "provided" ? { tools: [tool] } : {}) }] };
  const options = { schema: { fetch: remote() }, schemaRegistry: { "https://example.test/value": { type: "string", description: text } } };
  const generated = await generateRemoteMcpArtifact(configuration, options);
  const { digest, ...payload } = generated.artifact;
  expect(digest).toBe(createHash("sha256").update(JSON.stringify(payload)).digest("hex"));
  expect(generated.module).toBe(`// Generated remote MCP schema artifact. Credentials are resolved by the host.\nexport default JSON.parse(${JSON.stringify(JSON.stringify(generated.artifact))});\n`);
  const limit = Math.max(Buffer.byteLength(generated.json), Buffer.byteLength(generated.module));
  await expect(generateRemoteMcpArtifact(configuration, { ...options, maxArtifactBytes: limit })).resolves.toEqual(generated);
  const hash = vi.spyOn(crypto.subtle, "digest"), stringify = vi.spyOn(JSON, "stringify");
  await expect(generateRemoteMcpArtifact(configuration, { ...options, maxArtifactBytes: limit - 1 })).rejects.toThrow("MCP artifact byte limit exceeded");
  expect(hash).not.toHaveBeenCalled();
  expect(stringify.mock.calls.some(([value]) => value !== null && typeof value === "object" && "digest" in value)).toBe(false);
});

it("rejects already oversized supplied data before connecting to an absent schema", async () => {
  const fetch = remote();
  await expect(generateRemoteMcpArtifact({ version: 1, servers: [server, { ...server, name: "provided", tools: [tool] }] },
    { maxArtifactBytes: 400, schema: { fetch } })).rejects.toThrow("MCP artifact byte limit exceeded");
  expect(fetch).not.toHaveBeenCalled();
});

it("stops discovery before another page or server after the first page exceeds admission", async () => {
  const configuration = { version: 1, servers: [server, { ...server, name: "later", url: "https://later.test/mcp" }] };
  const generated = await generateRemoteMcpArtifact(configuration, { schema: { fetch: remote() } });
  const limit = Math.max(Buffer.byteLength(generated.json), Buffer.byteLength(generated.module)) - 1;
  const fetch = remote("next");
  const oversized = { ...tool, description: text.repeat(50) };
  const original = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (...args) => {
    const response = await original(...args);
    if (args[1]?.method === "POST" && JSON.parse(String(args[1].body)).method === "tools/list") {
      const body = await response.json();
      body.result.tools = [oversized];
      return Response.json(body);
    }
    return response;
  });
  await expect(generateRemoteMcpArtifact(configuration, { maxArtifactBytes: limit, schema: { fetch } })).rejects.toThrow("MCP artifact byte limit exceeded");
  const posts = fetch.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(posts.every(([url]) => String(url) === server.url)).toBe(true);
  expect(posts.filter(([, init]) => JSON.parse(String(init!.body)).method === "tools/list")).toHaveLength(1);
});

it.each(["failure", "abort"])("releases retained staging on hash %s", async outcome => {
  const controller = new AbortController(), reason = new Error(outcome);
  const release = vi.fn(), registerCleanup = vi.fn();
  vi.spyOn(crypto.subtle, "digest").mockImplementation(async () => {
    if (outcome === "failure") throw reason;
    controller.abort(reason);
    return new ArrayBuffer(32);
  });
  await expect(resolveRemoteMcpArtifact(empty, { schema: { signal: controller.signal } },
    { memoryBudget: { reserve: () => release }, registerCleanup })).rejects.toBe(reason);
  expect(release).toHaveBeenCalledOnce();
  expect(registerCleanup).not.toHaveBeenCalled();
});
