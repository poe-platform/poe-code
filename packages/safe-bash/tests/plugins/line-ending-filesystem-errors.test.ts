import assert from "node:assert/strict";
import test from "node:test";
import { FsError, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, lineEndingCommands } from "../../src/index.js";

for (const command of ["dos2unix", "unix2dos"]) {
  test(`${command} reports publication errors through the bundled engine`, async () => {
    const memory = createMemoryFuseFileSystem();
    const input = command === "dos2unix" ? "A\r\n" : "A\n";
    await writeFuseFile(memory, "/input", Buffer.from(input));
    const fs = { ...memory, async publish() { throw new FsError("EROFS"); } };
    const shell = new Shell({ fs }).use(lineEndingCommands());
    try {
      const result = await shell.exec(`${command} input`);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `${command}: input: Read-only file system\n${command}: problems converting file input\n`);
      assert.equal(Buffer.from(await readFuseFile(memory, "/input")).toString(), input);
      const quiet = await shell.exec(`${command} -q input`);
      assert.equal(quiet.exitCode, 0);
      assert.equal(quiet.stdout, "");
      assert.equal(quiet.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(memory, "/input")).toString(), input);
    } finally { await shell.dispose(); }
  });
}
