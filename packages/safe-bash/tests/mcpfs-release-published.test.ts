import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveFusePath } from "@poe-code/safe-fs/core";
import { createMcpFileSystem } from "../src/commands/mcpfs/index.js";

test("bundled mcpfs permits a pending tool callback to await handle release", async () => {
  const fs = createMcpFileSystem({
    servers: [{ name: "a", url: "https://a/mcp", tools: [{ name: "echo", inputSchema: { type: "object" } }] }],
    requestTimeoutMs: Infinity,
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      let result: object;
      if (request.method === "server/discover") {
        result = { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } };
      } else {
        assert.equal(request.method, "tools/call");
        await release();
        result = { content: [{ type: "text", text: "released" }] };
      }
      return Response.json({ jsonrpc: "2.0", id: request.id, result: { resultType: "complete", ttlMs: 0, cacheScope: "private", ...result } });
    }
  });
  const tool = await resolveFusePath(fs, "/a/tools/echo");
  const fh = await fs.open(tool.ino);
  const release = (): Promise<void> => fs.release(tool.ino, fh);
  const output = await fs.ioctl!(tool.ino, fh, "mcpfs/call", new TextEncoder().encode("{}"));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(output)).content, [{ type: "text", text: "released" }]);
  await assert.rejects(fs.read(tool.ino, fh, 0n, 1), { code: "EBADF" });
  await tool.forget();
  const destruction = fs.destroy();
  assert.equal(fs.destroy(), destruction);
  await destruction;
});
