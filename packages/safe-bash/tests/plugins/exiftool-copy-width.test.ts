import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool uses the larger copy-number width through the shell", async t => {
  const original = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/Rose.PNG", original);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('exiftool -o "/out/R%4.2c.png" /Rose.PNG /Rose.PNG');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["R0000.png", "R0001.png"]);
  for (const path of ["/Rose.PNG", "/out/R0000.png", "/out/R0001.png"]) {
    assert.deepEqual(await readFuseFile(fs, path), original);
  }
});
