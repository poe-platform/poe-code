import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool expands dotted extensions and numbers copy collisions", async t => {
  const original = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/Rose.PNG", original);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('exiftool -o "/out/%f%-c%lE" /Rose.PNG /Rose.PNG');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["Rose-1.png", "Rose.png"]);
  for (const path of ["/Rose.PNG", "/out/Rose.png", "/out/Rose-1.png"]) {
    assert.deepEqual(await readFuseFile(fs, path), original);
  }
});
