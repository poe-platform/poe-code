import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool filters explicit files directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  await writeFuseFile(fs, "/a.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const command of [
    "exiftool -ext PNG -s3 -FileName a.png missing.jpg",
    "exiftool --extension .JPG -s3 -FileName a.png missing.jpg",
    'value=$(exiftool -ext png -s3 -FileName a.png missing.jpg); exiftool -p "$value" a.png',
  ]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "a.png\n");
  }
  const skipped = await shell.exec("exiftool -ext gif -Title=New missing.jpg");
  assert.equal(skipped.exitCode, 0, skipped.stderr);
  assert.equal(skipped.stdout, "");
  assert.equal(skipped.stderr, "");
});
