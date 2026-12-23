import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";

test("bundled ExifTool reuses TIFF metadata space across equal-length Artist writes", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  // TIFF 6.0: one strip at byte 512 and an out-of-line Artist string.
  const bytes = new Uint8Array(514), view = new DataView(bytes.buffer);
  bytes.set([73, 73, 42, 0, 8, 0, 0, 0, 3, 0]);
  for (const [i, [tag, type, count, value]] of [[273, 4, 1, 512], [279, 4, 1, 1], [315, 2, 6, 256]].entries()) {
    const start = 10 + i * 12;
    view.setUint16(start, tag!, true); view.setUint16(start + 2, type!, true);
    view.setUint32(start + 4, count!, true); view.setUint32(start + 8, value!, true);
  }
  bytes.set(new TextEncoder().encode("River\0"), 256);
  bytes[512] = 0x87;
  await writeFuseFile(fs, "/a.tif", bytes);
  let size = 0;
  for (const artist of ["Ocean", "River", "Ocean"]) {
    const result = await shell.exec("exiftool -overwrite_original -Artist=" + artist + " a.tif");
    assert.equal(result.exitCode, 0, result.stderr);
    const edited = await readFuseFile(fs, "/a.tif");
    size ||= edited.length;
    assert.equal(edited.length, size);
    assert.equal(edited[512], 0x87);
    const read = await shell.exec("exiftool -s3 -Artist a.tif");
    assert.equal(read.exitCode, 0, read.stderr);
    assert.equal(read.stdout, artist + "\n");
  }
});
