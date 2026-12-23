import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool orders files directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  for (const file of ["a.png", "b.png"]) await writeFuseFile(fs, "/" + file, png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [command, expected] of [
    ["exiftool -fileOrder FileName -s3 -FileName b.png a.png", "======== a.png\na.png\n======== b.png\nb.png\n    2 image files read\n"],
    ['value=$(exiftool -fileOrder FileName -s3 -FileName b.png a.png); exiftool -p "$value" a.png', "======== a.png\na.png\n======== b.png\nb.png\n    2 image files read\n"],
    ["exiftool -fileOrder -FileName -s3 -FileName a.png b.png", "======== b.png\nb.png\n======== a.png\na.png\n    2 image files read\n"],
    ["exiftool -s3 -FileName b.png a.png", "======== b.png\nb.png\n======== a.png\na.png\n    2 image files read\n"],
    ["exiftool -q -s3 -FileName b.png a.png", "b.png\na.png\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
  for (const file of ["a.png", "b.png"]) assert.deepEqual(await readFuseFile(fs, "/" + file), png);
});
