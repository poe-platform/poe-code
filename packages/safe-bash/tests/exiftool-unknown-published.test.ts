import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-unknown.json" with { type: "json" };

test("bundled ExifTool reveals unregistered JPEG ASCII tags only when requested", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const input = new Uint8Array(Buffer.from(fixture.image, "hex"));
  await writeFuseFile(fs, "/image.jpg", input);
  for (const flag of ["", "-u"]) {
    const result = await shell.exec(`exiftool ${flag} -s image.jpg`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const lines = result.stdout.split("\n").filter(line => line.startsWith("Exif_0x")).map(line => line + "\n").join("");
    assert.equal(lines, flag ? fixture.unknown : "");
    assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
  }
});
