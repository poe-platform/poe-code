import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool sequences distinct output files", async t => {
  const original = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  const fs = createMemoryFuseFileSystem();
  for (const file of ["/Rose.PNG", "/Star.PNG"]) await writeFuseFile(fs, file, original);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('exiftool -o "/out/%57.4C%f.png" /Rose.PNG /Star.PNG');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["0057Rose.png", "0058Star.png"]);
  for (const path of ["/Rose.PNG", "/Star.PNG", "/out/0057Rose.png", "/out/0058Star.png"]) {
    assert.deepEqual(await readFuseFile(fs, path), original);
  }
});
