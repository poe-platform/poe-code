import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { hostnameCommands } from "../../src/commands/hostname/index.js";

test("published hostname reports file errors and preserves shell identity", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/directory");
  await symlinkFusePath(fs, "/loop", "/loop");
  const shell = new Shell({ fs }).use(hostnameCommands({ allowSet: true }));
  try {
    assert.equal((await shell.exec("hostname original; hostname -y original-nis")).exitCode, 0);
    for (const [path, reason] of [["/directory", "Is a directory"], ["/loop", "Too many levels of symbolic links"], ["/missing", "No such file or directory"]]) {
      const result = await shell.exec(`hostname -F ${path}`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `hostname: ${reason}\n`);
    }
    const unchanged = await shell.exec("hostname; hostname -y");
    assert.equal(unchanged.exitCode, 0);
    assert.equal(unchanged.stderr, "");
    assert.equal(unchanged.stdout, "original\noriginal-nis\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/etc/hostname")), "original\n");
    await writeFuseFile(fs, "/name", new TextEncoder().encode("updated\n"));
    const updated = await shell.exec("hostname -F /name; hostname");
    assert.equal(updated.exitCode, 0);
    assert.equal(updated.stderr, "");
    assert.equal(updated.stdout, "updated\n");
  } finally {
    await shell.dispose();
  }
});
