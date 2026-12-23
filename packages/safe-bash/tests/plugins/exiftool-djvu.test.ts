import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads DjVu INFO directly and through shell substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array([
    65, 84, 38, 84, 70, 79, 82, 77, 0, 0, 0, 22, 68, 74, 86, 85,
    73, 78, 70, 79, 0, 0, 0, 10, 0, 3, 0, 3, 26, 0, 72, 0, 22, 1,
  ]);
  await writeFuseFile(fs, "/chart.djvu", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -FileType -FileTypeExtension -MIMEType -ImageWidth -ImageHeight chart.djvu");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "chart.djvu", FileType: "DJVU", FileTypeExtension: "djvu", MIMEType: "image/vnd.djvu", ImageWidth: 3, ImageHeight: 3 }]);
  const substitution = await shell.exec('width=$(exiftool -s3 -ImageWidth chart.djvu); exiftool -p "$width" chart.djvu');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stdout, "3\n");
  assert.deepEqual(await readFuseFile(fs, "/chart.djvu"), bytes);
});
