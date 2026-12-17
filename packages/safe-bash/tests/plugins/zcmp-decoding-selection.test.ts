import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zcmpCommands } from "../../src/commands/zcmp/index.js";

test("bundled zcmp selects decompression by operand suffix and requires a valid lone archive", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zcmpCommands());
  const plain = Buffer.from("hi\n"), gzip = gzipSync(plain);
  try {
    await writeFuseFile(fs, "/data", plain);
    await writeFuseFile(fs, "/data.gz", gzip);
    await writeFuseFile(fs, "/data.bin", gzip);
    await writeFuseFile(fs, "/bad", plain);
    await writeFuseFile(fs, "/bad.gz", plain);
    for (const [command, exitCode] of [["zcmp -s data.gz data", 0], ["zcmp -s data.bin data", 1], ["zcmp -s data.gz data.bin", 1]] as const) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, "", ""]);
    }
    const invalid = await shell.exec("zcmp bad.gz");
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /not in gzip format/);
    assert.deepEqual(await readFuseFile(fs, "/data.gz"), new Uint8Array(gzip));
    assert.deepEqual(await readFuseFile(fs, "/bad.gz"), new Uint8Array(plain));
  } finally { await shell.dispose(); }
});
