import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { commCommands } from "../../src/commands/comm/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../src/fs/readonly/index.js";
import { Shell } from "../../src/shell/index.js";

for (const [locale, left, right] of [
  ["en_US.ISO-8859-1", Buffer.from([0xe9, 10]), Buffer.from([0xf6, 10])],
  ["en_US.UTF-8", Buffer.from("é\n"), Buffer.from("ö\n")],
] as const) {
  test(`bundled comm distinguishes records in ${locale}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/left", left);
    await writeFuseFile(fs, "/right", right);
    const shell = new Shell({ fs: createReadOnlyFuseFileSystem(fs), env: { LC_ALL: locale } }).use(commCommands());
    try {
      const result = await shell.exec("comm --check-order /left /right");
      assert.deepEqual(result.stdoutBytes, new Uint8Array([...left, 9, ...right]));
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      const common = await shell.exec("comm -12 /left /right");
      assert.equal(common.stdout, "");
      assert.equal(common.stderr, "");
      assert.equal(common.exitCode, 0);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/left")), left);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/right")), right);
    } finally {
      await shell.dispose();
    }
  });
}
