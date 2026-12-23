import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads Picture Info exposure through shell composition", async t => {
  // APP12 ASCII [picture info], Shutter=10000 microseconds.
  const bytes = new Uint8Array(Buffer.from("ffd8ffec00215b7069637475726520696e666f5d0d0a536875747465723d31303030300d0affd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/frame.jpg", bytes);
  const result = await shell.exec("exiftool -j -G1 -n -ExposureTime frame.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "frame.jpg", "PictureInfo:ExposureTime": 0.01 }]);
  const composed = await shell.exec('exposure=$(exiftool -s3 -ExposureTime frame.jpg); exiftool -p "$exposure" frame.jpg');
  assert.deepEqual({ exitCode: composed.exitCode, stdout: composed.stdout, stderr: composed.stderr },
    { exitCode: 0, stdout: "1/100\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/frame.jpg"), bytes);
});
