import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import fixture from "../fixtures/exiftool-diff.json" with { type: "json" };

test("bundled ExifTool separates reads directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands()).use(printfCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [file, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + file, Buffer.from(hex, "hex"));
  const direct = await shell.exec("exiftool -s3 -ISO image.jpg -execute -s3 -Artist other.jpg");
  assert.equal(direct.exitCode, 0, direct.stderr);
  assert.equal(direct.stdout, "100\nGreen\n");
  assert.equal(direct.stderr, "");
  const substitution = await shell.exec('value=$(exiftool -s3 -ISO image.jpg -execute12 -s3 -Artist other.jpg); printf "%s\\n" "$value"');
  assert.deepEqual(substitution, direct);
  for (const [file, hex] of Object.entries(fixture.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + file)).toString("hex"), hex);
});
