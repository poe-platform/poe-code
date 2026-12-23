import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import recording from "./fixtures/exiftool-nikon-quality.json" with { type: "json" };

test("bundled ExifTool formats Nikon Quality and preserves raw values", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  const input = Buffer.from(recording.files["input.jpg"], "hex");
  try {
    await writeFuseFile(fs, "/input.jpg", input);
    for (const [option, expected] of [["", "Fine"], ["-n ", "FINE  "]]) {
      const result = await shell.exec(`exiftool -j ${option}-Quality input.jpg`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.jpg", Quality: expected }]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.jpg")), input);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
