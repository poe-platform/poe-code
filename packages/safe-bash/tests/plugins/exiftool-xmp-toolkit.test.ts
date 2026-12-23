import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads the JPEG packet toolkit through the shell", async t => {
  const payload = Buffer.from('http://ns.adobe.com/xap/1.0/\0<m:xmpmeta xmlns:m="adobe:ns:meta/" m:xmptk="Packet writer 7">'
    + '<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></m:xmpmeta>');
  const jpeg = Uint8Array.from([255, 216, 255, 225,
    (payload.length + 2) >>> 8, (payload.length + 2) & 255, ...payload, 255, 217]);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/image.jpg", jpeg);
  const result = await shell.exec("exiftool -j -G1 -XMPToolkit /image.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/image.jpg", "XMP-x:XMPToolkit": "Packet writer 7" }]);
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), jpeg);
});
