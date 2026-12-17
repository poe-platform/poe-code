import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zegrepCommands } from "../../src/commands/zegrep/index.js";

test("bundled zegrep preserves context shorthand and color options", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zegrepCommands());
  t.after(() => shell.dispose());
  const compressed = gzipSync("before\nhit\nafter\n");
  await writeFuseFile(fs, "/input.gz", compressed);
  for (const [options, stdout] of [
    ["-2 --color", "before\nhit\nafter\n"],
    ["--color=always", "\x1b[01;31m\x1b[Khit\x1b[m\x1b[K\n"],
  ] as const) {
    const result = await shell.exec(`zegrep ${options} 'hit|missing' /input.gz`);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: 0, stdout, stderr: "",
    }, options);
  }
  assert.deepEqual(await readFuseFile(fs, "/input.gz"), new Uint8Array(compressed));
});
