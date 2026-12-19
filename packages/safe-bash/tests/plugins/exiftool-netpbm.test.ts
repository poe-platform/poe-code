import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads dimensions from commented Netpbm headers", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.ppm", new TextEncoder().encode("P6\n# dimensions\n16 12\n255\n"));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -ImageWidth -ImageHeight /image.ppm");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/image.ppm", ImageWidth: 16, ImageHeight: 12 }]);
});
