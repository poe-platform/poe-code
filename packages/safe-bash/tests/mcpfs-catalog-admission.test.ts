import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/core";
import { createMcpFileSystem } from "../src/commands/mcpfs/index.js";

test("published mcpfs rejects catalog records before encoding and recovers", async context => {
  const description = "x".repeat(1100);
  let oversized = true, recordEncodings = 0;
  const encode = TextEncoder.prototype.encode;
  context.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, input?: string) {
    if (input?.includes(description) && !input.includes('"jsonrpc"')) recordEncodings++;
    return encode.call(this, input);
  });
  const fs = createMcpFileSystem({
    servers: [{ name: "a", url: "https://a/mcp" }], limits: { maxCatalogBytes: 1024 },
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      let result: object;
      switch (request.method) {
        case "server/discover": result = { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } }; break;
        case "tools/list": result = { tools: [{ name: oversized ? "oversize" : "echo", description: oversized ? description : "ok", inputSchema: { type: "object" } }] }; break;
        default: throw new Error(`Unexpected MCP method: ${request.method}`);
      }
      return Response.json({ jsonrpc: "2.0", id: request.id, result: { resultType: "complete", ttlMs: 0, cacheScope: "private", ...result } });
    }
  });
  try {
    await assert.rejects(readFuseDirectory(fs, "/a/tools"), { code: "ENOSPC" });
    assert.equal(recordEncodings, 0);
    oversized = false;
    const entries = await readFuseDirectory(fs, "/a/tools");
    assert.deepEqual(entries.map(entry => new TextDecoder().decode(entry.name)), ["echo"]);
  } finally { await fs.destroy(); }
});
