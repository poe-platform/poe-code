import { createDeviceFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";

import { Shell, standardCommands } from "../../src/core.js";

for (const override of [false, true]) {
  it(`borrows an existing device overlay supplied ${override ? "per execution" : "to the shell"}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", new TextEncoder().encode("retained"));
    const devices = createDeviceFuseFileSystem(memory);
    const peer = new Shell({ fs: devices }).use(standardCommands());
    const shell = new Shell({ fs: override ? memory : devices }).use(standardCommands());
    try {
      assert.equal((await shell.exec("cat /file", override ? { fs: devices } : {})).stdout, "retained");
      if (!override) await shell.dispose();
      assert.deepEqual(await readFuseFile(devices, "/file"), new TextEncoder().encode("retained"));
      assert.equal((await peer.exec("cat /file; cat /dev/null")).stdout, "retained");
    } finally {
      await shell.dispose();
      await peer.dispose();
      await devices.destroy();
      await memory.destroy();
    }
  });
}
