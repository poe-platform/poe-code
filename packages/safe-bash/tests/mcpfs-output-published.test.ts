import assert from "node:assert/strict";
import { test } from "node:test";
import { openFuseFile } from "@poe-code/safe-fs/core";
import { createMcpFileSystem } from "../src/commands/mcpfs/index.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const input = encoder.encode("{}");

for (const operation of ["mcpfs/call", "mcpfs/inspect"]) {
  test(`bundled ${operation} admits output before encoding`, async context => {
    const options = {
      servers: [{ name: "a", url: "https://a/mcp", tools: [{ name: "echo", description: 'é😀\n"\\', inputSchema: { type: "object" } }] }],
      maxResponseBytes: 4096,
      fetch: async (_url: string | URL | Request, init?: RequestInit) => {
        const request = JSON.parse(String(init?.body));
        const result = request.method === "server/discover"
          ? { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } }
          : { content: [{ type: "text", text: "123456789" }], isError: true };
        return Response.json({ jsonrpc: "2.0", id: request.id, result: { resultType: "complete", ttlMs: 0, cacheScope: "private", ...result } });
      }
    };
    const reference = createMcpFileSystem(options);
    const opened = await openFuseFile(reference, "/a/tools/echo", { flag: "r" });
    let expected: string;
    try {
      expected = decoder.decode(await reference.ioctl!(opened.ino, opened.fh, operation, input));
      if (operation === "mcpfs/call") assert.deepEqual(JSON.parse(expected), { resultType: "complete", ttlMs: 0, cacheScope: "private", content: [{ type: "text", text: "123456789" }], isError: true });
    } finally { await opened.release(); await reference.destroy(); }
    const size = encoder.encode(expected).length;
    for (const maxOutputBytes of [8, size - 1, size]) {
      const fs = createMcpFileSystem({ ...options, limits: { maxOutputBytes } });
      const tool = await openFuseFile(fs, "/a/tools/echo", { flag: "r" });
      const encode = TextEncoder.prototype.encode;
      let fullEncodes = 0;
      const spy = context.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, value?: string) {
        if (value === expected) fullEncodes++;
        return encode.call(this, value);
      });
      try {
        const call = fs.ioctl!(tool.ino, tool.fh, operation, input);
        if (maxOutputBytes < size) {
          await assert.rejects(call, { code: "EFBIG" });
          assert.equal(fullEncodes, 0);
        } else {
          assert.equal(decoder.decode(await call), expected);
          assert.equal(fullEncodes, 1);
        }
      } finally { spy.mock.restore(); await tool.release(); await fs.destroy(); }
    }
  });
}
