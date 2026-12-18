import { afterEach, expect, it, vi } from "vitest";
import { callRemoteMcpTool } from "./tool-call.js";
import { accessRemoteMcpResources, snapshotRemoteMcpResourceRequest } from "./resources.js";
import { withRemoteMcpClient } from "./remote.js";

const client = vi.hoisted(() => ({
  callTool: vi.fn(async () => ({ content: [] })),
  readResource: vi.fn(async () => ({ contents: [] })),
  listResources: vi.fn(async () => ({ resources: [] }))
}));
vi.mock("./remote.js", async original => ({
  ...await original<typeof import("./remote.js")>(),
  withRemoteMcpClient: vi.fn(async (_server, _options, callback) => {
    await Promise.resolve();
    return callback(client);
  })
}));
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });
const server = { name: "echo", url: "https://example.test/mcp" };

it("rejects oversized direct requests before cloning, serialization or encoding", async () => {
  const clone = vi.spyOn(globalThis, "structuredClone");
  const stringify = vi.spyOn(JSON, "stringify");
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  await expect(callRemoteMcpTool(server, { name: "echo", arguments: { text: "x".repeat(32) } }, { maxInputBytes: 1 }))
    .rejects.toThrow("MCP tool input byte limit exceeded");
  expect(() => snapshotRemoteMcpResourceRequest({ operation: "read", uri: "urn:" + "x".repeat(32) }, 1))
    .toThrow("MCP resource input byte limit exceeded");
  expect(clone).not.toHaveBeenCalled();
  expect(stringify).not.toHaveBeenCalled();
  expect(encode).not.toHaveBeenCalled();
  expect(withRemoteMcpClient).not.toHaveBeenCalled();
});

it("stops counting a long string as soon as the input ceiling is reached", async () => {
  const request = { name: "echo", arguments: { text: "é".repeat(256) } };
  const charCodeAt = vi.spyOn(String.prototype, "charCodeAt");
  const clone = vi.spyOn(globalThis, "structuredClone");
  const stringify = vi.spyOn(JSON, "stringify");
  await expect(callRemoteMcpTool(server, request, { maxInputBytes: 64 })).rejects.toThrow("input byte limit");
  expect(charCodeAt.mock.calls.length).toBeLessThan(64);
  expect(clone).not.toHaveBeenCalled();
  expect(stringify).not.toHaveBeenCalled();
});

it.each([
  { nested: [[], {}, [null, true, false, 0, -0, 1e21, 1e-7]] },
  { 'é"\\': ['é中😀', '\b\f\n\r\t\u0000\u001f', '\ud800', '\udc00', '\ud800x'] }
])("uses exact JSON bytes and isolates nested tool arguments: %j", async arguments_ => {
  const request = { name: "echo", arguments: arguments_ };
  const expected = structuredClone(request);
  const bytes = new TextEncoder().encode(JSON.stringify(request)).byteLength;
  await expect(callRemoteMcpTool(server, request, { maxInputBytes: bytes - 1 })).rejects.toThrow("input byte limit");
  const pending = callRemoteMcpTool(server, request, { maxInputBytes: bytes });
  Object.values(arguments_)[0]!.push("changed");
  await pending;
  expect(client.callTool).toHaveBeenCalledWith(expected, expect.anything());
});

it.each([
  { operation: "read" as const, uri: "urn:é中😀" },
  { operation: "list" as const, cursor: 'é中😀"\\\n\ud800' }
])("uses exact resource JSON bytes and isolates dispatch: %j", async request => {
  const expected = request.operation === "read" ? { uri: request.uri } : { cursor: request.cursor };
  const bytes = new TextEncoder().encode(JSON.stringify(request)).byteLength;
  expect(() => snapshotRemoteMcpResourceRequest(request, bytes - 1)).toThrow("input byte limit");
  const pending = accessRemoteMcpResources(server, request, { maxInputBytes: bytes });
  if (request.operation === "read") request.uri = "urn:changed";
  else request.cursor = "changed";
  await pending;
  expect(request.operation === "read" ? client.readResource : client.listResources)
    .toHaveBeenCalledWith(expected, expect.anything());
});

it("retains unlimited input and rejects cancellation before copying", async () => {
  await expect(callRemoteMcpTool(server, { name: "echo", arguments: { text: "é" } }, { maxInputBytes: Infinity }))
    .resolves.toEqual({ content: [] });
  expect(snapshotRemoteMcpResourceRequest({ operation: "list" }, Infinity)).toEqual({ operation: "list" });
  const clone = vi.spyOn(globalThis, "structuredClone");
  const reason = new Error("cancelled"), signal = AbortSignal.abort(reason);
  await expect(callRemoteMcpTool(server, { name: "echo" }, { maxInputBytes: 1, signal })).rejects.toBe(reason);
  await expect(accessRemoteMcpResources(server, { operation: "list" }, { maxInputBytes: 1, signal })).rejects.toBe(reason);
  expect(clone).not.toHaveBeenCalled();
});
