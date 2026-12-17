import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, readlinkFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { readlinkCommands } from "../../src/commands/readlink/index.js";

test("bundled readlink preserves byte operands and targets through shell redirection", async () => {
  const backing = createMemoryFuseFileSystem();
  await symlinkFusePath(backing, "target", "/raw-link");
  // The memory backend is UTF-8-only; expose byte names at its FUSE boundary.
  const fs = {
    ...backing,
    async lookup(parent: Parameters<typeof backing.lookup>[0], name: Uint8Array, options?: Parameters<typeof backing.lookup>[2]) {
      const translated = name.length === 1 && name[0] === 0xff ? "raw-link" : name.length === 1 && name[0] === 0xfe ? "absent" : undefined;
      return backing.lookup(parent, translated ? new TextEncoder().encode(translated) : name, options);
    },
    async readlink() { return Uint8Array.of(0xfe); },
  };
  const shell = new Shell({ fs }).use(readlinkCommands());
  try {
    const result = await shell.exec("readlink -z $'/\\xff' > /result; readlink -m $'/\\xfe' >> /result");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/result"), Uint8Array.of(0xfe, 0, 47, 0xfe, 10));
    assert.equal(await readlinkFusePath(backing, "/raw-link"), "target");
  } finally { await shell.dispose(); }
});
