import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool preserves numeric colors and descriptive output through the shell", async t => {
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const labeled = await shell.exec("exiftool -ImageWidth -ColorType /image.png");
  assert.equal(labeled.exitCode, 0, labeled.stderr);
  assert.equal(labeled.stdout, "Image Width                     : 1\nColor Type                      : Grayscale with Alpha\n");
  const numeric = await shell.exec('value=$(exiftool -n -s3 -ColorType /image.png); printf "%s" "$value"');
  assert.equal(numeric.exitCode, 0, numeric.stderr);
  assert.equal(numeric.stdout, "4");
  assert.deepEqual(await readFuseFile(fs, "/image.png"), new Uint8Array(bytes));
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
});
