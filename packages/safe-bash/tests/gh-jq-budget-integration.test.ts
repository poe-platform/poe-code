import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh stops jq before later results when formatted output cannot fit", async () => {
  for (const { expression, limit, output } of [
    { expression: '"é", ""', limit: 4, output: "é\n\n" },
    { expression: '"é", "", error("unread result")', limit: 3 },
    { expression: '"abcd", error("unread result")', limit: 4 },
    { expression: '{"a":1}, {"b":2}, error("unread result")', limit: 15 },
  ]) {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(ghCommands({
      limits: { maxOutputBytes: limit },
      http: async () => ({ status: 200, headers: {}, body: new TextEncoder().encode("null") }),
    }));
    try {
      const result = await shell.exec(`gh api repos/owner/repo --jq '${expression}'`);
      assert.equal(result.stdout, output ?? "");
      assert.equal(result.exitCode, output === undefined ? 1 : 0, result.stderr);
      assert.ok(Buffer.byteLength(result.stdout) <= limit);
      if (output === undefined) {
        assert.ok(result.stderr.includes("output byte limit") || result.stderr.includes("maxOutputBytes"), result.stderr);
        assert.ok(!result.stderr.includes("unread result"), result.stderr);
      } else {
        assert.equal(result.stderr, "");
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  }
});
