import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool returns long JSON directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const jpeg = new Uint8Array(Buffer.from("ffd8ffe1002245786966000049492a0008000000010012010300010000000600000000000000ffd9", "hex"));
  await writeFuseFile(fs, "/a.jpg", jpeg);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const command of [
    "exiftool -j -l -Orientation a.jpg",
    'value=$(exiftool -j -long -Orientation a.jpg); exiftool -p "$value" a.jpg',
  ]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "a.jpg", Orientation: { desc: "Orientation", val: "Rotate 90 CW", num: 6 } }]);
  }
  assert.deepEqual(await readFuseFile(fs, "/a.jpg"), jpeg);
});
