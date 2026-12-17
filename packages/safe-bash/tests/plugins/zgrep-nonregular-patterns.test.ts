import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zgrepCommands } from "../../src/commands/zgrep/index.js";

test("bundled zgrep reuses a consumable descriptor pattern source across files", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zgrepCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/a.gz", gzipSync("hit\nmiss\n"));
  await writeFuseFile(fs, "/b", Buffer.from("miss\nhit again\n"));
  const result = await shell.exec("zgrep -f /dev/fd/3 /a.gz /b 3<<'PATTERNS'\nhit\nPATTERNS\n");
  assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
    exitCode: 0, stdout: "/a.gz:hit\n/b:hit again\n", stderr: "",
  });
});
