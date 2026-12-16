import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";

test("bundled hexdump and hd preserve shell byte operands", async () => {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
  };
  const path = new BytePath(Uint8Array.of(47, 255));
  const input = Uint8Array.of(65, 66, 67, 68);
  await writeFuseFile(fs, path, input);
  const shell = new Shell({ fs }).use(hexdumpCommands());
  try {
    for (const command of ["hexdump -C", "hd"]) {
      const result = await shell.exec(`${command} -s1 -n2 $'\\377'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
        0, "00000001  42 43                                             |BC|\n00000003\n", "",
      ]);
    }
    assert.deepEqual(await readFuseFile(fs, path), input);
  } finally { await shell.dispose(); }
});
