import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool writes redirected stdin and numbered multi-file destinations", async t => {
  const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.png", original);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const stream = await shell.exec("exiftool -Title=stream - < /input.png > /stream.png");
  assert.equal(stream.exitCode, 0, stream.stderr);
  assert.equal(stream.stdout, "");
  assert.equal(stream.stderr, "");
  const created = await shell.exec('exiftool -Title=copy -o "/copies/%f%-c.%e" /stream.png /stream.png');
  assert.equal(created.exitCode, 0, created.stderr);
  assert.equal(created.stdout, "    1 directories created\n    2 image files created\n");
  assert.equal(created.stderr, "");
  const read = await shell.exec("exiftool -q -s3 -Title /stream.png /copies/stream.png /copies/stream-1.png");
  assert.equal(read.exitCode, 0, read.stderr);
  assert.equal(read.stdout, "stream\ncopy\ncopy\n");
  assert.equal(read.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/input.png"), new Uint8Array(original));
});
