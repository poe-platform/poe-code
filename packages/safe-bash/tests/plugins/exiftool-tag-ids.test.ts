import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reports EXIF IDs directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const jpeg = new Uint8Array(Buffer.from("ffd8ffe1002245786966000049492a0008000000010012010300010000000600000000000000ffd9", "hex"));
  await writeFuseFile(fs, "/a.jpg", jpeg);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -decimal -Orientation a.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "a.jpg", Orientation: { id: 274, val: "Rotate 90 CW" } }]);
  const substitution = await shell.exec('value=$(exiftool -hex -s3 -Orientation a.jpg); exiftool -p "$value" a.jpg');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stdout, "0x0112 Rotate 90 CW\n");
  assert.equal(substitution.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/a.jpg"), jpeg);
});
