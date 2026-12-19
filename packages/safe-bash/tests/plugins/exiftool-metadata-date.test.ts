import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool normalizes JPEG XMP MetadataDate with numeric output", async t => {
  const payload = Buffer.from('http://ns.adobe.com/xap/1.0/\0<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    + '<r:Description xmlns:m="http://ns.adobe.com/xap/1.0/" m:MetadataDate="2024-02-29T12:34:56+01:30"/></r:RDF>');
  const jpeg = Uint8Array.from([255, 216, 255, 225,
    (payload.length + 2) >>> 8, (payload.length + 2) & 255, ...payload, 255, 217]);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/image.jpg", jpeg);
  const result = await shell.exec("exiftool -j -n -MetadataDate /image.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/image.jpg", MetadataDate: "2024:02:29 12:34:56+01:30" }]);
});
