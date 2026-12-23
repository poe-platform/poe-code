import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-binary-tags.json" with { type: "json" };

test("bundled ExifTool exports exact JPEG and text tag files", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  try {
    for (const [name, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
    const result = await shell.exec("exiftool -W %t.%s -b -ThumbnailImage -Artist photo.jpg");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "    2 output files created\n");
    assert.equal(result.stderr, "");
    for (const [name, hex] of Object.entries(fixture.outputs)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
    for (const [name, hex] of Object.entries(fixture.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
  } finally { await shell.dispose(); await fs.destroy(); }
});
