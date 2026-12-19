import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool writes, replaces and removes JPEG lens ranges", async t => {
  const fs = createMemoryFuseFileSystem();
  const original = new Uint8Array([255, 216, 255, 217]);
  await writeFuseFile(fs, "/lens.jpg", original);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [assignment, expected] of [
    ['-LensInfo="24-70mm f/2.8-4"', "24 70 2.8 4\n"],
    ['-LensInfo#="50 50 1.4 1.4"', "50 50 1.4 1.4\n"],
    ["-LensInfo=", ""],
  ]) {
    const write = await shell.exec(`exiftool ${assignment} -overwrite_original /lens.jpg`);
    assert.equal(write.exitCode, 0, write.stderr);
    assert.equal(write.stderr, "");
    assert.equal(write.stdout, "    1 image files updated\n");
    const read = await shell.exec("exiftool -n -s3 -LensInfo /lens.jpg");
    assert.equal(read.exitCode, 0, read.stderr);
    assert.equal(read.stdout, expected);
    assert.equal(read.stderr, "");
    assert.deepEqual((await readFuseFile(fs, "/lens.jpg")).slice(-2), original.slice(-2));
  }
});
