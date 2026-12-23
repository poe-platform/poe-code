import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads raw JPEG 2000 dimensions and identity", async t => {
  // OpenJPEG 2.5.4 SOC/SIZ header for a 64x64 four-component image.
  const bytes = new Uint8Array(Buffer.from("ff4fff510032000000000040000000400000000000000000000000400000004000000000000000000004070101070101070101070101", "hex"));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/chart.j2k", bytes);
  const result = await shell.exec("exiftool -j -ImageWidth -ImageHeight -FileType -FileTypeExtension -MIMEType chart.j2k");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "chart.j2k", ImageWidth: 64, ImageHeight: 64,
    FileType: "J2C", FileTypeExtension: "j2c", MIMEType: "image/x-j2c" }]);
  const substituted = await shell.exec('width=$(exiftool -s3 -ImageWidth chart.j2k); exiftool -p "$width" chart.j2k');
  assert.deepEqual({ exitCode: substituted.exitCode, stdout: substituted.stdout, stderr: substituted.stderr },
    { exitCode: 0, stdout: "64\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/chart.j2k"), bytes);
});
