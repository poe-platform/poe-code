import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-diff.json" with { type: "json" };

test("bundled ExifTool appends, overwrites and aggregates text reports", async () => {
  for (const [command, destination, expected, summary] of [
    ["exiftool -w+ txt -s3 -ISO image.jpg", "image.txt", "previous\n100\n", "    0 output files created\n    1 output files appended\n"],
    ["exiftool -w! txt -s3 -ISO image.jpg", "image.txt", "100\n", "    1 output files created\n"],
    ["exiftool -w+! %0fall.txt -s3 -ISO image.jpg other.jpg", "all.txt", "100\n200\n", "    2 image files read\n    1 output files created\n"],
  ] as const) {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
    try {
      for (const [name, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
      await writeFuseFile(fs, "/" + destination, new TextEncoder().encode("previous\n"));
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, summary);
      assert.equal(result.stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/" + destination)), expected);
      for (const [name, hex] of Object.entries(fixture.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
    } finally { await shell.dispose(); await fs.destroy(); }
  }
});
