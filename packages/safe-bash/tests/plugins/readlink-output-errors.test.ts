import assert from "node:assert/strict";
import { test } from "node:test";
import { symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { readlinkCommands } from "../../src/commands/readlink/index.js";
import { FsError } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled readlink reports a failed redirect and stops reading operands", async () => {
  const backing = createMemoryFuseFileSystem();
  await symlinkFusePath(backing, "first-target", "/first");
  await symlinkFusePath(backing, "second-target", "/second");
  let readlinks = 0, writes = 0;
  const shell = new Shell({ fs: {
    ...backing,
    async readlink(...args) { readlinks++; return backing.readlink(...args); },
    async write() { writes++; throw new FsError("ENOSPC", { syscall: "write" }); },
  } }).use(readlinkCommands());
  try {
    const result = await shell.exec("readlink -q /first /second > /out");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "readlink: ENOSPC: no space left on device, write\n");
    assert.equal(writes, 1);
    assert.equal(readlinks, 1);
  } finally {
    await shell.dispose();
  }
});
