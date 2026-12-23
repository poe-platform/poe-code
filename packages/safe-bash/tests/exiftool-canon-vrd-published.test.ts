import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixtures from "./fixtures/exiftool-canon-vrd.json" with { type: "json" };

test("bundled ExifTool reads Canon VRD titles and preserves JPEG dimensions and bytes", async () => {
  for (const fixture of fixtures) {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
    const input = Buffer.from(fixture.jpeg, "hex");
    try {
      await writeFuseFile(fs, "/frame.jpg", input);
      const result = await shell.exec("exiftool -j -G1 -Title -ImageWidth -ImageHeight frame.jpg");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "frame.jpg", "XMP-dc:Title": fixture.title,
        "File:ImageWidth": 8, "File:ImageHeight": 8 }]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/frame.jpg")), input);
    } finally { await shell.dispose(); await fs.destroy(); }
  }
});
