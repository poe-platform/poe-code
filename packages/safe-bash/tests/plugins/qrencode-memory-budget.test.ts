import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { optionalCommands } from "../../src/lazy-optional.js";

test("bundled qrencode reserves invocation memory before replacing a file", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("original");
  await writeFuseFile(fs, "/input", new TextEncoder().encode("HELLO"));
  await writeFuseFile(fs, "/out", original);
  const shell = new Shell({ fs }).use(optionalCommands({ commands: ["qrencode"] }));
  const command = "qrencode -t PNG -s 4 -l L -v 0 -o /out -r /input";
  try {
    await assert.rejects(shell.exec(command, { limits: { maxMemoryBytes: 2 * 1024 * 1024 } }), {
      limit: "maxMemoryBytes"
    });
    assert.deepEqual(await readFuseFile(fs, "/out"), original);
    const result = await shell.exec(`${command}; ${command}`, { limits: { maxMemoryBytes: 5 * 1024 * 1024 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual([...((await readFuseFile(fs, "/out")).subarray(0, 8))], [137, 80, 78, 71, 13, 10, 26, 10]);
  } finally {
    await shell.dispose();
  }
});
