import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool writes remaining tags after collisions and appends in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  await writeFuseFile(fs, "/image.png", png);
  await writeFuseFile(fs, "/image-ImageWidth.txt", new TextEncoder().encode("previous\n"));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());

  const collision = await shell.exec('exiftool -W "%f-%t.%s" -s3 -ImageWidth -ImageHeight image.png');
  assert.equal(collision.exitCode, 1);
  assert.equal(collision.stderr, "Output file image-ImageWidth.txt already exists for image.png\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/image-ImageWidth.txt")), "previous\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/image-ImageHeight.txt")), "1\n");

  const appended = await shell.exec('summary=$(exiftool -W+ "%f-%t.%s" -s3 -ImageWidth image.png); exiftool -p "$summary" image.png');
  assert.equal(appended.exitCode, 0, appended.stderr);
  assert.equal(appended.stderr, "");
  assert.equal(appended.stdout, "    0 output files created\n    1 output files appended\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/image-ImageWidth.txt")), "previous\n1\n");
  assert.deepEqual(await readFuseFile(fs, "/image.png"), png);
});
