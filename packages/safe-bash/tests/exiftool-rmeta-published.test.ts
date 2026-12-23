import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-rmeta.json" with { type: "json" };

test("bundled ExifTool exposes Ricoh RMETA Condition", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  const input = Buffer.from(fixture.jpeg, "hex");
  try {
    await writeFuseFile(fs, "/frame.jpg", input);
    const result = await shell.exec("exiftool -j -G1 -Condition frame.jpg");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "frame.jpg", "RMETA:Condition": "Good" }]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/frame.jpg")), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
