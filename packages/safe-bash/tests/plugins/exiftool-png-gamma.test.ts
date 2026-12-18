import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads PNG decoding gamma and preserves the chunk during edits", async t => {
  const fs = createMemoryFuseFileSystem();
  // ExifTool 13.59 PNG.pm: stored 50000 reports decoding Gamma=2.
  const png = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000467414d410000c3500099b5340000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex"));
  await writeFuseFile(fs, "/gamma.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [command, expected] of [
    ["exiftool -s3 -Gamma gamma.png", "2\n"],
    ['value=$(exiftool -n -s3 -Gamma gamma.png); exiftool -p "[$value]" gamma.png', "[2]\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  }
  const edited = await shell.exec("exiftool -overwrite_original -Title=new gamma.png");
  assert.equal(edited.exitCode, 0, edited.stderr);
  assert.deepEqual((await readFuseFile(fs, "/gamma.png")).subarray(33, 49), png.subarray(33, 49));
});
