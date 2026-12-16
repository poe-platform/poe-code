import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, lineEndingCommands, Shell } from "../../src/index.js";

for (const command of ["dos2unix", "unix2dos"]) {
  test(`${command} new-file conversion uses the current shell umask`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = command === "dos2unix" ? "a\r\n" : "a\n";
    const output = command === "dos2unix" ? "a\n" : "a\r\n";
    await writeFuseFile(fs, "/input", Buffer.from(input), { mode: 0o666 });
    const shell = new Shell({ fs }).use(lineEndingCommands());
    try {
      const result = await shell.exec(`umask 077; ${command} -q -n input private; umask 000; ${command} -q -n input shared`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal((await statFusePath(fs, "/private")).mode! & 0o777, 0o600);
      assert.equal((await statFusePath(fs, "/shared")).mode! & 0o777, 0o666);
      assert.equal(Buffer.from(await readFuseFile(fs, "/private")).toString(), output);
      assert.equal(Buffer.from(await readFuseFile(fs, "/shared")).toString(), output);
      assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), input);
      assert.equal((await statFusePath(fs, "/input")).mode! & 0o777, 0o666);
    } finally { await shell.dispose(); }
  });
}
