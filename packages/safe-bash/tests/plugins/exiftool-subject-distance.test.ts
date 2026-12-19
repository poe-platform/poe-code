import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool displays subject distance in metres directly and in substitutions", async t => {
  const bytes = new Uint8Array(Buffer.from("ffd8ffe1003c45786966000049492a0008000000010069870400010000001a00000000000000010006920500010000002c000000000000000300000002000000ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [command, expected] of [
    ["exiftool -s3 -SubjectDistance /image.jpg", "1.5 m\n"],
    ['value=$(exiftool -s3 -SubjectDistance /image.jpg); exiftool -p "$value" /image.jpg', "1.5 m\n"],
    ["exiftool -s3 -n -SubjectDistance /image.jpg", "1.5\n"],
    ["exiftool -s3 -SubjectDistance# /image.jpg", "1.5\n"],
  ]) {
    const result = await shell.exec(command!);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), bytes);
});
