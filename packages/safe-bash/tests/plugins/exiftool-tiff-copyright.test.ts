import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads and writes both TIFF Copyright notices", async t => {
  const original = new Uint8Array(Buffer.from("SUkqAFAAAAAAJUpvAgADkAIAFAAAACoAAACGkgcAEQAAAD4AAAAAAAAAMjAyNDowMjoyOSAxMjozNDo1NgBBU0NJSQAAAEEgY29tbWVudAATAAABBAABAAAAAgAAAAEBBAABAAAAAgAAAAIBAwABAAAACAAAAAMBAwABAAAAAQAAAAYBAwABAAAAAQAAABEBBAABAAAACAAAABIBAwABAAAAAQAAABUBAwABAAAAAQAAABYBBAABAAAAAgAAABcBBAABAAAABAAAABoBBQABAAAAOgEAABsBBQABAAAAQgEAABwBAwABAAAAAQAAACgBAwABAAAAAgAAADEBAgALAAAASgEAADsBAgAGAAAAVgEAAJiCAgAUAAAAXAEAAGmHBAABAAAADAAAAOj9BwANAAAAcAEAAAAAAAAsAQAAAQAAAJYAAAABAAAAQXVkaXQgdG9vbAAAcGFnZTAAUGhvdG9ncmFwaGVyAEVkaXRvcgBvcGFxdWUtZGF0YS0w", "base64"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.tif", original);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const read = await shell.exec("exiftool -j -Copyright /image.tif");
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), [{ SourceFile: "/image.tif", Copyright: "Photographer\nEditor" }]);
  const write = await shell.exec("exiftool '-Copyright=New photographer\nNew editor' /image.tif");
  assert.equal(write.exitCode, 0, write.stderr);
  assert.equal(write.stderr, "");
  const reread = await shell.exec("exiftool -j -Copyright /image.tif");
  assert.equal(reread.exitCode, 0, reread.stderr);
  assert.deepEqual(JSON.parse(reread.stdout), [{ SourceFile: "/image.tif", Copyright: "New photographer\nNew editor" }]);
  assert.deepEqual(await readFuseFile(fs, "/image.tif_original"), original);
});
