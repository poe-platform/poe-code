import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads GIF dimensions directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.gif", new Uint8Array([71, 73, 70, 56, 57, 97, 16, 0, 12, 0, 0, 0, 0]));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const direct = await shell.exec("exiftool -j -ImageWidth -ImageHeight image.gif");
  assert.equal(direct.exitCode, 0, direct.stderr);
  assert.deepEqual(JSON.parse(direct.stdout), [{ SourceFile: "image.gif", ImageWidth: 16, ImageHeight: 12 }]);
  const substitution = await shell.exec('width=$(exiftool -s3 -ImageWidth image.gif); exiftool -p "$width" image.gif');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stdout, "16\n");
});
