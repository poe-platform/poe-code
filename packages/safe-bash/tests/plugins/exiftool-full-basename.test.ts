import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool copies full basenames and lowercases their extensions", async t => {
  const original = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/Rose.PNG", original);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const copied = await shell.exec('exiftool -o "/copies/%F" /Rose.PNG');
  assert.equal(copied.exitCode, 0, copied.stderr);
  assert.equal(copied.stdout, "    1 directories created\n    1 image files copied\n");
  assert.equal(copied.stderr, "");
  const lowered = await shell.exec('exiftool -o "/copies/%lF" /Rose.PNG');
  assert.equal(lowered.exitCode, 0, lowered.stderr);
  assert.equal(lowered.stdout, "    1 image files copied\n");
  assert.equal(lowered.stderr, "");
  for (const path of ["/Rose.PNG", "/copies/Rose.PNG", "/copies/rose.png"]) {
    assert.deepEqual(await readFuseFile(fs, path), original);
  }
});
