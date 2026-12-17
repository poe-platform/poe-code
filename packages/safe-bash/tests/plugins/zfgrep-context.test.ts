import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zfgrepCommands } from "../../src/commands/zfgrep/index.js";

test("bundled zfgrep accepts numeric context and preserves fixed-string matching", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zfgrepCommands());
  t.after(() => shell.dispose());
  const compressed = gzipSync("before\nhit\nafter\n");
  await writeFuseFile(fs, "/input.gz", compressed);
  const match = await shell.exec("zfgrep -2 hit /input.gz");
  assert.deepEqual([match.exitCode, match.stdout, match.stderr], [0, "before\nhit\nafter\n", ""]);
  const absent = await shell.exec("zfgrep -2 h.t /input.gz");
  assert.deepEqual([absent.exitCode, absent.stdout, absent.stderr], [1, "", ""]);
  assert.deepEqual(await readFuseFile(fs, "/input.gz"), new Uint8Array(compressed));
});
