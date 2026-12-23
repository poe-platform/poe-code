import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-docx-titles.json" with { type: "json" };

test("bundled ExifTool emits a single DOCX title of parts as a JSON string", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  const bytes = Buffer.from(fixture.docx, "base64");
  try {
    await writeFuseFile(fs, "/chart.docx", bytes);
    const result = await shell.exec("exiftool -j -TitlesOfParts chart.docx");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, fixture.stdout);
    assert.deepEqual(await readFuseFile(fs, "/chart.docx"), new Uint8Array(bytes));
  } finally { await shell.dispose(); await fs.destroy(); }
});
