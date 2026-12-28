import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { findCommands } from "../src/commands/find/index.js";

test("bundled find honors per-invocation character locales", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(findCommands());
  try {
    await mkdirFusePath(fs, "/tree");
    for (const name of ["A", "é", "É", "界"]) await writeFuseFile(fs, `/tree/${name}`, Uint8Array.of(255));
    await symlinkFusePath(fs, "é", "/link");
    for (const [script, names] of [
      ["LC_ALL=C.UTF-8 find tree -name '[[:alpha:]]' -print0", ["tree/A", "tree/é", "tree/É", "tree/界"]],
      ["LC_ALL=C find tree -name '?' -print0", ["tree/A"]],
      ["LANG=C.UTF-8 LC_CTYPE=C find tree -iname é -print0", ["tree/é"]],
      ["LC_ALL=C.UTF-8 find tree -ipath 'TREE/É' -print0", ["tree/é", "tree/É"]],
      ["LC_ALL=C find link -lname '?' -print0", []],
      ["LC_ALL=C.UTF-8 find link -ilname É -print0", ["link"]],
    ] as const) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, script);
      assert.equal(result.stderr, "", script);
      assert.deepEqual(result.stdout.split("\0").sort(), [...names, ""].sort(), script);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
