import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

for (const maxRetainedBytes of [20_000, 256_000]) {
  test(`bundled csvsort accounts for replay cache pages (${maxRetainedBytes} bytes)`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(csvkitCommands({ limits: { maxRetainedBytes } }));
    t.after(() => shell.dispose());
    await writeFuseFile(fs, "/rows.csv", new TextEncoder().encode("x\nbbbbbbbbbbbbbbbb\naaaaaaaaaaaaaaaa\n"));
    const result = await shell.exec("csvsort -y0 -I /rows.csv");
    if (maxRetainedBytes === 20_000) {
      assert.equal(result.exitCode, 78);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("retained byte budget exceeded"));
    } else {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "x\naaaaaaaaaaaaaaaa\nbbbbbbbbbbbbbbbb\n");
    }
  });
}
