import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads JPEG ColorComponents in display, numeric and JSON modes", async t => {
  const bytes = new Uint8Array([255, 216, 255, 192, 0, 11, 8, 0, 9, 0, 17, 1, 1, 17, 0, 255, 217]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const flags of ["", "-n"]) {
    const result = await shell.exec(`exiftool -s3 ${flags} -ColorComponents /image.jpg`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "1\n");
    assert.equal(result.stderr, "");
  }
  const json = await shell.exec("exiftool -j -ColorComponents -ImageWidth -ImageHeight /image.jpg");
  assert.equal(json.exitCode, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), [{ SourceFile: "/image.jpg", ColorComponents: 1, ImageWidth: 17, ImageHeight: 9 }]);
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), bytes);
});
