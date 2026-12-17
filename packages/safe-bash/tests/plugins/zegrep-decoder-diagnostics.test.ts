import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zegrepCommands } from "../../src/commands/zegrep/index.js";

test("bundled zegrep -s reports decoder errors and continues to matching input", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zegrepCommands());
  t.after(() => shell.dispose());
  const broken = Buffer.from("1f8b0800", "hex");
  const valid = gzipSync("hit\n");
  await writeFuseFile(fs, "/broken.gz", broken);
  await writeFuseFile(fs, "/valid.gz", valid);
  const result = await shell.exec("zegrep -s 'hit|miss' /broken.gz /valid.gz");
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "/valid.gz:hit\n");
  assert.match(result.stderr, /unexpected end|truncated/);
  assert.equal(result.stderr.trim().split("\n").length, 1);
  assert.deepEqual(await readFuseFile(fs, "/broken.gz"), new Uint8Array(broken));
  assert.deepEqual(await readFuseFile(fs, "/valid.gz"), new Uint8Array(valid));
});
