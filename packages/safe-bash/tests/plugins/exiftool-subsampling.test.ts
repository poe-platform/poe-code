import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads JPEG sampling in display, numeric and JSON modes", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", new Uint8Array([
    255, 216, 255, 192, 0, 17, 8, 0, 9, 0, 17, 3, 1, 34, 0, 2, 17, 1, 3, 17, 1, 255, 217,
  ]));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [flags, expected] of [["", "YCbCr4:2:0 (2 2)\n"], ["-n", "2 2\n"]]) {
    const result = await shell.exec(`exiftool -s3 ${flags} -YCbCrSubSampling /image.jpg`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  }
  const result = await shell.exec("exiftool -j -n -YCbCrSubSampling -ImageWidth -ImageHeight /image.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/image.jpg", YCbCrSubSampling: "2 2", ImageWidth: 17, ImageHeight: 9 }]);
});
