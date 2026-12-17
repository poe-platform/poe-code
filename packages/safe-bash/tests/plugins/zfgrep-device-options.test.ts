import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zfgrepCommands } from "../../src/commands/zfgrep/index.js";

test("bundled zfgrep forwards device actions and preserves fixed-string matches", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zfgrepCommands());
  t.after(() => shell.dispose());
  const plain = new TextEncoder().encode("axb\na.b\n");
  const compressed = gzipSync(plain);
  await writeFuseFile(fs, "/plain", plain);
  await writeFuseFile(fs, "/compressed.gz", compressed);
  const neighbor = await shell.exec("zfgrep -n 'a.b' /plain");
  assert.deepEqual([neighbor.exitCode, neighbor.stdout, neighbor.stderr], [0, "2:a.b\n", ""]);
  const match = await shell.exec("zfgrep --devices=skip 'a.b' /plain /compressed.gz");
  assert.deepEqual([match.exitCode, match.stdout, match.stderr], [0, "/plain:a.b\n/compressed.gz:a.b\n", ""]);
  const absent = await shell.exec("zfgrep -D read absent /plain /compressed.gz");
  assert.deepEqual([absent.exitCode, absent.stdout, absent.stderr], [1, "", ""]);
  assert.deepEqual(await readFuseFile(fs, "/plain"), plain);
  assert.deepEqual(await readFuseFile(fs, "/compressed.gz"), new Uint8Array(compressed));
});
