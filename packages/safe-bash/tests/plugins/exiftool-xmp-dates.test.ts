import assert from "node:assert/strict";
import { test } from "node:test";
import { SaxesParser } from "saxes";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool stores ISO XMP dates and preserves the original sidecar", async t => {
  const original = new TextEncoder().encode('<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description/></r:RDF>');
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/s.xmp", original);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('exiftool "-CreateDate=2024:02:29 12:34:56+01:00" "-ModifyDate=2025:01:02 03:04:05-03:00" /s.xmp');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "    1 image files updated\n");
  const dates: string[] = [];
  const parser = new SaxesParser({ xmlns: true });
  parser.on("text", text => dates.push(text));
  parser.write(new TextDecoder().decode(await readFuseFile(fs, "/s.xmp"))).close();
  assert.deepEqual(dates.sort(), ["2024-02-29T12:34:56+01:00", "2025-01-02T03:04:05-03:00"]);
  assert.deepEqual(await readFuseFile(fs, "/s.xmp_original"), original);
});
