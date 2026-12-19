import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool normalizes IPTC dates and times even with -n", async t => {
  // APP13 Photoshop IPTC resource: dataset 2:30 = 20240229, 2:35 = 123456+0130.
  const iim = [28, 2, 30, 0, 8, ...Buffer.from("20240229"),
    28, 2, 35, 0, 11, ...Buffer.from("123456+0130")];
  const payload = [...Buffer.from("Photoshop 3.0\0"), 56, 66, 73, 77, 4, 4, 0, 0,
    0, 0, 0, iim.length, ...iim, 0];
  const input = Uint8Array.from([255, 216, 255, 237, 0, payload.length + 2, ...payload, 255, 217]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", input);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const flags of ["", "-n"]) {
    const result = await shell.exec(`exiftool -j ${flags} -ReleaseDate -ReleaseTime /image.jpg`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/image.jpg",
      ReleaseDate: "2024:02:29", ReleaseTime: "12:34:56+01:30" }]);
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
});
