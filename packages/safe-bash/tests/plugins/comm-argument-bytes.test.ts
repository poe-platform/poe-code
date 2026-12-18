import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { commCommands } from "../../src/commands/comm/index.js";

for (const [delimiter, byte] of [["$'\\xff'", 255], ["'|'", 124]] as const) {
  for (const admitted of [true, false]) {
    test(`bundled comm ${admitted ? "accepts" : "rejects"} delimiter ${delimiter} at the original argument byte boundary`, async t => {
      const fs = createMemoryFuseFileSystem();
      const left = new TextEncoder().encode("a\nc\n"), right = new TextEncoder().encode("b\nc\n");
      await writeFuseFile(fs, "/left", left);
      await writeFuseFile(fs, "/right", right);
      const maxArgumentBytes = "--output-delimiter/left/right".length + (admitted ? 1 : 0);
      const shell = new Shell({ fs }).use(commCommands({ limits: { maxArgumentBytes } }));
      t.after(() => shell.dispose());
      const result = await shell.exec(`comm --output-delimiter ${delimiter} /left /right`);
      assert.equal(result.exitCode, admitted ? 0 : 1, result.stderr);
      assert.equal(result.stderr, admitted ? "" : "comm: EFBIG: table-text argument limit exceeded\n");
      assert.deepEqual(result.stdoutBytes, admitted
        ? Uint8Array.of(97, 10, byte, 98, 10, byte, byte, 99, 10)
        : new Uint8Array());
      assert.deepEqual(await readFuseFile(fs, "/left"), left);
      assert.deepEqual(await readFuseFile(fs, "/right"), right);
    });
  }
}
