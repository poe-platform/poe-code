import { afterEach, expect, it, vi } from "vitest";
import { readFuseDirectory } from "@poe-code/safe-fs/core";
import { createMcpFileSystem } from "./index.js";
import { encoder } from "./paths.js";
import { jsonBytes } from "./json-bytes.js";

afterEach(() => vi.restoreAllMocks());

it.each(["tool", "resource", "metadata"])("rejects oversized %s catalogs before encoding and retries transactionally", async kind => {
  let oversized = true;
  const description = "x".repeat(1100);
  const fs = createMcpFileSystem({
    servers: [{ name: "a", url: "https://a/mcp" }],
    limits: { maxCatalogBytes: 1024 },
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      const names = oversized ? ["before", "oversize"] : ["after"];
      let result: object;
      switch (request.method) {
        case "server/discover": result = {
          supportedVersions: ["2026-07-28"], capabilities: kind === "resource" ? { resources: {} } : { tools: {} },
          instructions: kind === "metadata" && oversized ? description : "ok"
        }; break;
        case "tools/list": result = { tools: names.map(name => ({ name, inputSchema: { type: "object" },
          description: kind === "tool" && name === "oversize" ? description : "ok" })) }; break;
        case "resources/list": result = { resources: names.map(name => ({ name, uri: `memo://${name}`,
          description: name === "oversize" ? description : "ok" })) }; break;
        case "resources/templates/list": result = { resourceTemplates: [] }; break;
        default: throw new Error(`Unexpected method: ${request.method}`);
      }
      return Response.json({ jsonrpc: "2.0", id: request.id, result: { resultType: "complete", ttlMs: 0, cacheScope: "private", ...result } });
    }
  });
  const encode = vi.spyOn(encoder, "encode");
  const path = kind === "resource" ? "/a/resources" : "/a/tools";
  try {
    await expect(readFuseDirectory(fs, path)).rejects.toMatchObject({ code: "ENOSPC" });
    expect(encode.mock.calls.some(([text]) => text?.includes(description))).toBe(false);
    oversized = false;
    const entries = await readFuseDirectory(fs, kind === "resource" ? `${path}/memo` : path);
    expect(entries.map(entry => new TextDecoder().decode(entry.name))).toEqual(["after"]);
  } finally { await fs.destroy(); }
});

it.each([
  { name: "echo", description: 'é😀\ud800\udfff\n\t\b\r\f"\\\u0000', inputSchema: { type: "object" } },
  { 'é😀"\u0000': [null, true, false, 1.5, -2, { missing: undefined, value: "ok" }] }
])("counts JSON UTF-8 bytes exactly without serializing records", value => {
  const expected = new TextEncoder().encode(JSON.stringify(value)).length;
  const stringify = vi.spyOn(JSON, "stringify");
  const admit = (capacity: number) => (size: number) => { if (size > capacity) throw new Error("full"); };
  expect(() => jsonBytes(value, admit(expected - 1))).toThrow("full");
  expect(jsonBytes(value, admit(expected))).toBe(expected);
  expect(jsonBytes(value, admit(Infinity))).toBe(expected);
  expect(stringify.mock.calls.every(([item]) => item === null || typeof item !== "object" && typeof item !== "string")).toBe(true);
});

it("stops counting at the byte limit without visiting the rest of a rejected record", () => {
  const tail = vi.fn(() => "unvisited");
  const value = { description: "x".repeat(1100), get tail() { return tail(); } };
  const admit = vi.fn((size: number) => { if (size > 1024) throw new Error("full"); });
  expect(() => jsonBytes(value, admit)).toThrow("full");
  expect(admit).toHaveBeenLastCalledWith(1025);
  expect(tail).not.toHaveBeenCalled();
});
