import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool formats lens ranges and preserves numeric reads", async t => {
  // Big-endian ExifIFD LensInfo rationals: 18, 55, 3.5, 5.6.
  const bytes = new Uint8Array(Buffer.from(
    "ffd8ffe100544578696600004d4d002a00000008000187690004000000010000001a00000000" +
    "0001a4320005000000040000002c000000000000001200000001000000370000000100000007000000020000001c00000005ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/lens.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const command of [
    "exiftool -s3 -LensInfo -LensInfo# /lens.jpg",
    'value=$(exiftool -s3 -LensInfo /lens.jpg); exiftool -p "$value" /lens.jpg; exiftool -s3 -n -LensInfo /lens.jpg',
  ]) {
    const result = await shell.exec(command);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
      { exitCode: 0, stdout: "18-55mm f/3.5-5.6\n18 55 3.5 5.6\n", stderr: "" });
  }
  assert.deepEqual(await readFuseFile(fs, "/lens.jpg"), bytes);
});
