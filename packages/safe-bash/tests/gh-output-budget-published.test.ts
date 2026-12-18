import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh bounds HTTP errors redirected through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  let requests = 0;
  const shell = new Shell({ fs }).use(ghCommands({ limits: { maxOutputBytes: 4 }, http: async () => {
    requests++;
    return { status: 400, headers: {}, body: new TextEncoder().encode("abcdefghijklmnop") };
  } }));
  try {
    const result = await shell.exec("gh api probe 2>&1");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "gh: gh output byte limit exceeded\n");
    assert.equal(result.stderr, "");
    assert.equal(requests, 1);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
