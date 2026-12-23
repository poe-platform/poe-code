import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-printim.json" with { type: "json" };

test("bundled ExifTool redirects the original PrintIM block", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  const input = Buffer.from(fixture.jpeg, "hex");
  try {
    await writeFuseFile(fs, "/print.jpg", input);
    const result = await shell.exec("exiftool -b -PrintIM print.jpg > print.bin");
    assert.equal(result.exitCode, fixture.code, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, fixture.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/print.bin")).toString("hex"), fixture.stdout);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/print.jpg")), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
