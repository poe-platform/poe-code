import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads PCX bounds directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(128);
  bytes.set([10, 5, 1, 8, 0, 2, 0, 4, 15, 2, 11, 4]);
  bytes[65] = 3;
  bytes[66] = 16;
  await writeFuseFile(fs, "/image.pcx", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const direct = await shell.exec("exiftool -j -ImageWidth -ImageHeight image.pcx");
  assert.equal(direct.exitCode, 0, direct.stderr);
  assert.deepEqual(JSON.parse(direct.stdout), [{ SourceFile: "image.pcx", ImageWidth: 16, ImageHeight: 12 }]);
  const substitution = await shell.exec('width=$(exiftool -s3 -ImageWidth image.pcx); exiftool -p "$width" image.pcx');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stdout, "16\n");
});
