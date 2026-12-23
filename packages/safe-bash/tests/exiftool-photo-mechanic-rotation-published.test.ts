import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-photo-mechanic-rotation.json" with { type: "json" };

test("bundled ExifTool reads Photo Mechanic rotation in degrees and raw codes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  const input = Buffer.from(fixture.jpeg, "hex");
  try {
    await writeFuseFile(fs, "/news.jpg", input);
    for (const [options, expected] of [["", 90], ["-n", 1]] as const) {
      const result = await shell.exec(`exiftool -j -G1 ${options} -Rotation news.jpg`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "news.jpg", "PhotoMechanic:Rotation": expected }]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/news.jpg")), input);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
