import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, type FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { csplitCommands } from "../../src/commands/csplit/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled csplit preserves shell filename bytes through input, prefix, and suffix", async () => {
  // Model a byte-capable root on the UTF-8-only memory backend. Names are keyed
  // losslessly; reads, writes, retained identity, and owned cleanup remain real.
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => new TextEncoder().encode(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = {
    ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
  };
  const input = new TextEncoder().encode("a\nb\n");
  const path = new BytePath(Uint8Array.of(47, 253));
  await writeFuseFile(fs, path, input);
  const shell = new Shell({ fs, cwd: "/" }).use(csplitCommands());
  try {
    const result = await shell.exec("csplit -f $'\\xff' -b $'\\xfe%d' $'\\xfd' 2");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "2\n2\n");
    assert.equal(result.stderr, "");
    for (const index of [0, 1]) {
      assert.deepEqual(await readFuseFile(fs, new BytePath(Uint8Array.of(47, 255, 254, 48 + index))), input.slice(index * 2, index * 2 + 2));
    }
    assert.deepEqual(await readFuseFile(fs, path), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 3);
  } finally {
    await shell.dispose();
  }
});
