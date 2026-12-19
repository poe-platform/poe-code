import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled exiftool reads top-down BMP dimensions directly and in substitutions", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(54);
  const view = new DataView(bytes.buffer);
  bytes.set([66, 77]);
  view.setUint32(14, 40, true);
  view.setInt32(18, 16, true);
  view.setInt32(22, -12, true);
  await writeFuseFile(fs, "/image.bmp", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -ImageWidth -ImageHeight /image.bmp");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/image.bmp", ImageWidth: 16, ImageHeight: 12 }]);
  const substitution = await shell.exec('width=$(exiftool -s3 -ImageWidth /image.bmp); height=$(exiftool -s3 -ImageHeight /image.bmp); printf "%sx%s" "$width" "$height"');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stdout, "16x12");
});
