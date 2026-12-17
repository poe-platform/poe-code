import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, lineEndingCommands, Shell } from "../../src/index.js";

for (const command of ["dos2unix", "unix2dos"]) {
  test(`${command} exposes metadata and binary status through the bundled plugin`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(lineEndingCommands());
    try {
      const version = await shell.exec(`${command} --version input`, { stdin: "untouched\r\n" });
      assert.equal(version.exitCode, 0, version.stderr);
      assert.equal(version.stderr, "");
      assert.ok(version.stdout.startsWith(`${command} (Safe Bash) `));
      assert.deepEqual(await shell.exec(`${command} -V input`), version);
      const license = await shell.exec(`${command} -L`);
      assert.equal(license.exitCode, 0, license.stderr);
      assert.equal(license.stderr, "");
      assert.ok(license.stdout.startsWith("MIT License\n"));
      const input = Buffer.from("\0binary\r\n");
      await writeFuseFile(fs, "/input", input);
      const skipped = await shell.exec(`${command} --error-binary input`);
      assert.equal(skipped.exitCode, 1);
      assert.equal(skipped.stdout, "");
      assert.ok(skipped.stderr.includes("Skipping binary file input"));
      assert.deepEqual(await shell.exec(`${command} --error-binary --no-error-binary input`), {
        ...skipped, exitCode: 0,
      });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
    } finally { await shell.dispose(); }
  });
}
