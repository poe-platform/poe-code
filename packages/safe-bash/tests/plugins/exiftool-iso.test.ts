import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool separates ISO display values and preserves numeric reads", async t => {
  // Big-endian ExifIFD ISO SHORT values: 100, 200, 400.
  const bytes = new Uint8Array(Buffer.from(
    "ffd8ffe1003a4578696600004d4d002a00000008000187690004000000010000001a00000000" +
    "000188270003000000030000002c00000000006400c80190ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/iso.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -s3 -ISO -ISO# /iso.jpg; exiftool -s3 -n -ISO /iso.jpg");
  assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
    { exitCode: 0, stdout: "100, 200, 400\n100 200 400\n100 200 400\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/iso.jpg"), bytes);
});
