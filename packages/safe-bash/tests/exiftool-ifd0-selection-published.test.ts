import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-ifd0-selection.json" with { type: "json" };

test("bundled ExifTool selects IFD0 with chroma labels and no ExifIFD or unknown tags", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const input = Buffer.from(fixture.files["image.jpg"], "hex");
  await writeFuseFile(fs, "/image.jpg", input);
  const result = await shell.exec("exiftool " + fixture.args.join(" "));
  assert.equal(result.exitCode, fixture.expected.exitCode, result.stderr);
  assert.equal(result.stdout, fixture.expected.stdout);
  assert.equal(result.stderr, fixture.expected.stderr);
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), new Uint8Array(input));
  await assert.rejects(readFuseFile(fs, "/image.jpg_original"));
});
