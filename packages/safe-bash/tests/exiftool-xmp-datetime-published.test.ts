import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";

test("bundled ExifTool reads XMP-exif DateTime separately from ModifyDate", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const input = new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/">'
    + '<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description'
    + ' xmlns:e="http://ns.adobe.com/exif/1.0/" e:DateTime="2024-06-11T12:34:56+02:00"'
    + ' xmlns:m="http://ns.adobe.com/xap/1.0/" m:ModifyDate="2020-01-02T03:04:05Z"/>'
    + '</r:RDF></x:xmpmeta>');
  await writeFuseFile(fs, "/sidecar.xmp", input);
  const result = await shell.exec("exiftool -j -n -G1 -DateTime -ModifyDate sidecar.xmp");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "sidecar.xmp",
    "XMP-exif:DateTime": "2024:06:11 12:34:56+02:00", "XMP-xmp:ModifyDate": "2020:01:02 03:04:05Z" }]);
  assert.deepEqual(await readFuseFile(fs, "/sidecar.xmp"), input);
});
