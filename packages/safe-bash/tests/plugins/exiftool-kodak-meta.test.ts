import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool exposes Kodak Meta frame numbers through shell composition", async t => {
  // Big-endian APP3 Meta TIFF with SHORT FrameNumber = 4.
  const bytes = new Uint8Array(Buffer.from("ffd8ffe300224d65746100004d4d002a000000080001c3590003000000010004000000000000ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/frame.jpg", bytes);
  const result = await shell.exec("exiftool -j -G1 -n -FrameNumber frame.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "frame.jpg", "MetaIFD:FrameNumber": 4 }]);
  const substituted = await shell.exec('frame=$(exiftool -s3 -FrameNumber frame.jpg); exiftool -p "$frame" frame.jpg');
  assert.deepEqual({ exitCode: substituted.exitCode, stdout: substituted.stdout, stderr: substituted.stderr },
    { exitCode: 0, stdout: "4\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/frame.jpg"), bytes);
});
