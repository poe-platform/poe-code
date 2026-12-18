import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cpCommands } from "../../src/commands/cp/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published cp fills existing directories with no-clobber through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(cpCommands());
  try {
    await mkdirFusePath(fs, "/s/nested", { recursive: true });
    await mkdirFusePath(fs, "/d/nested", { recursive: true });
    await writeFuseFile(fs, "/s/nested/missing", Uint8Array.of(1));
    await writeFuseFile(fs, "/s/nested/existing", Uint8Array.of(2));
    await writeFuseFile(fs, "/d/nested/existing", Uint8Array.of(3));
    const result = await shell.exec("cp -RTn /s /d");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/d/nested/missing"), Uint8Array.of(1));
    assert.deepEqual(await readFuseFile(fs, "/d/nested/existing"), Uint8Array.of(3));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
