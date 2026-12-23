import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import recording from "./fixtures/exiftool-nikon-color-mode.json" with { type: "json" };

test("bundled ExifTool displays Nikon ColorMode and preserves its raw code", async () => {
  for (const row of recording.cases) {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
    try {
      for (const [name, hex] of Object.entries(recording.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
      const result = await shell.exec("exiftool " + row.args.join(" "));
      assert.equal(result.exitCode, row.exitCode, result.stderr);
      assert.equal(result.stderr, row.stderr);
      if (row.args.includes("-j")) assert.deepEqual(JSON.parse(result.stdout), JSON.parse(row.stdout));
      else assert.equal(result.stdout, row.stdout);
      for (const [name, hex] of Object.entries(recording.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
    } finally { await shell.dispose(); await fs.destroy(); }
  }
});
