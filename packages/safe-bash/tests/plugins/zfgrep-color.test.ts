import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zfgrepCommands } from "../../src/commands/zfgrep/index.js";

// GNU gzip 1.12 zfgrep / GNU grep 3.11; auto is plain for non-terminal output.
for (const [option, stdout] of [
  ["--color=always", "\x1b[01;31m\x1b[Ka.b\x1b[m\x1b[K\n"],
  ["--color", "a.b\n"],
] as const) test(`bundled zfgrep ${option} preserves fixed-string matching`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zfgrepCommands());
  t.after(() => shell.dispose());
  const compressed = gzipSync("a.b\naxb\n");
  await writeFuseFile(fs, "/input.gz", compressed);
  const result = await shell.exec(`zfgrep ${option} 'a.b' /input.gz`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
  assert.deepEqual(await readFuseFile(fs, "/input.gz"), new Uint8Array(compressed));
});
