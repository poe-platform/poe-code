import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { basencCommands } from "../../src/commands/basenc/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled basenc preserves GNU Base32hex aliases and ignore-garbage filtering", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(basencCommands());
  try {
    const decoded = await shell.exec("basenc --base32hex -d > /decoded", {
      stdin: "W0======X0======Y0======Z0======",
    });
    assert.equal(decoded.exitCode, 0);
    assert.equal(decoded.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/decoded"), Uint8Array.of(0xb0, 0xb8, 0xc0, 0xc8));

    const filtered = await shell.exec("basenc --base32hex -di > /filtered", { stdin: "W0======" });
    assert.equal(filtered.exitCode, 1);
    assert.equal(filtered.stderr, "basenc: invalid input\n");
    assert.deepEqual(await readFuseFile(fs, "/filtered"), new Uint8Array());
  } finally {
    await shell.dispose();
  }
});
