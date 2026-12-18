import assert from "node:assert/strict";
import { test } from "node:test";
import { openFuseFile } from "@poe-code/safe-fs/core";
import { createMcpFileSystem } from "../src/commands/mcpfs/index.js";

for (const limit of ["maxResourceBytes", "maxOpenBytes"] as const) {
  test(`published mcpfs admits text snapshots before encoding at ${limit}`, async context => {
    let text = "123456789", encodings = 0;
    const encode = TextEncoder.prototype.encode;
    context.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, input: string) {
      if (input === "123456789") encodings++;
      return encode.call(this, input);
    });
    const fs = createMcpFileSystem({
      servers: [{ name: "a", url: "https://a/mcp" }],
      limits: { [limit]: 8, maxCacheEntries: 0 },
      fetch: async (_url, init) => {
        const request = JSON.parse(String(init?.body));
        let result: object;
        switch (request.method) {
          case "server/discover": result = { supportedVersions: ["2026-07-28"], capabilities: { resources: {} } }; break;
          case "resources/list": result = { resources: [{ name: "memo", uri: "memo://one" }] }; break;
          case "resources/templates/list": result = { resourceTemplates: [] }; break;
          case "resources/read": result = { contents: [{ uri: "memo://one", text }] }; break;
          default: throw new Error(`Unexpected MCP method: ${request.method}`);
        }
        return Response.json({ jsonrpc: "2.0", id: request.id, result: { resultType: "complete", ttlMs: 0, cacheScope: "private", ...result } });
      }
    });
    try {
      await assert.rejects(openFuseFile(fs, "/a/resources/memo/one", { flag: "r" }), { code: limit === "maxResourceBytes" ? "EFBIG" : "ENOSPC" });
      assert.equal(encodings, 0);
      text = "12345678";
      const opened = await openFuseFile(fs, "/a/resources/memo/one", { flag: "r" });
      assert.equal(new TextDecoder().decode(await fs.read(opened.ino, opened.fh, 0n, 9)), text);
      await opened.release();
    } finally { await fs.destroy(); }
  });
}
