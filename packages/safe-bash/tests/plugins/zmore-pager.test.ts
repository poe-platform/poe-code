import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { baseAgentCommands } from "../../src/registry-entry.js";

test("bundled zmore dispatches PAGER inside the virtual shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync("hello\n");
  await writeFuseFile(fs, "/a.gz", compressed);
  const shell = new Shell({ fs }).use(baseAgentCommands());
  try {
    const result = await shell.exec("PAGER='cat -n' zmore /a.gz");
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode },
      { stdout: "     1\thello\n", stderr: "", exitCode: 0 });
    const missing = await shell.exec("PAGER=missing-pager zmore /a.gz");
    assert.equal(missing.exitCode, 127);
    assert.match(missing.stderr, /missing-pager/);
    assert.deepEqual(await readFuseFile(fs, "/a.gz"), new Uint8Array(compressed));
  } finally { await shell.dispose(); }
});
