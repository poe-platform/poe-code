import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, readlinkFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { realpathCommands } from "../../src/commands/realpath/index.js";

test("bundled realpath preserves byte operands and targets through shell redirection", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/target", new TextEncoder().encode("unchanged"));
  await symlinkFusePath(backing, "target", "/link");
  // The memory backend is UTF-8-only; expose byte names at its FUSE boundary.
  const fs = {
    ...backing,
    async lookup(parent: Parameters<typeof backing.lookup>[0], name: Uint8Array, options?: Parameters<typeof backing.lookup>[2]) {
      const translated = name.length === 1 && name[0] === 0xff ? "target" : undefined;
      return backing.lookup(parent, translated === undefined ? name : new TextEncoder().encode(translated), options);
    },
    async readlink() { return Uint8Array.of(0xff); },
  };
  const shell = new Shell({ fs }).use(realpathCommands());
  try {
    const result = await shell.exec("realpath -ez /link > /result; realpath -e --relative-to=/ $'/\\xff' >> /result");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/result"), Uint8Array.of(47, 0xff, 0, 0xff, 10));
    assert.equal(await readlinkFusePath(backing, "/link"), "target");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/target")), "unchanged");
  } finally { await shell.dispose(); }
});
