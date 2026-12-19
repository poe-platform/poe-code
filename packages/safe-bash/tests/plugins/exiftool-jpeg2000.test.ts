import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads JP2 dimensions directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  // JP2 signature and jp2h/ihdr only: height precedes width; no codestream.
  const bytes = new Uint8Array(Buffer.from("0000000c6a5020200d0a870a0000001e6a70326800000016696864720000000c00000010000307070000", "hex"));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const file of ["image.jp2", "image.jpeg2000"]) {
    await writeFuseFile(fs, "/" + file, bytes);
    const direct = await shell.exec("exiftool -j -ImageWidth -ImageHeight " + file);
    assert.equal(direct.exitCode, 0, direct.stderr);
    assert.deepEqual(JSON.parse(direct.stdout), [{ SourceFile: file, ImageWidth: 16, ImageHeight: 12 }]);
  }
  const substitution = await shell.exec('width=$(exiftool -s3 -ImageWidth image.jp2); exiftool -p "$width" image.jp2');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stdout, "16\n");
});
