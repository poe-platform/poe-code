import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-diff.json" with { type: "json" };

test("bundled ExifTool compares selected JPEG metadata through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [name, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  for (const row of fixture.cases) {
    const result = await shell.exec("exiftool " + row.args.join(" "));
    assert.equal(result.exitCode, row.exitCode, result.stderr);
    assert.equal(result.stdout, row.stdout);
    assert.equal(result.stderr, row.stderr);
  }
  for (const [name, hex] of Object.entries(fixture.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
});
