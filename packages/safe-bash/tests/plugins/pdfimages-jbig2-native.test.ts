import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument, cosDict, cosName, cosNumber, cosStream, dictSet } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdfimagesCommands } from "../../src/commands/pdfimages/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled pdfimages lists and copies JBIG2 with unsupported refinement globals", async () => {
  // Empty Huffman/refinement dictionary, followed by a one-pixel page.
  const globals = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 0x10, 3, 0, 0, 0, 0, 0, 0, 0, 0);
  const encoded = Uint8Array.of(0, 0, 0, 1, 48, 0, 1, 0, 0, 0, 19,
    0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  const doc = PdfDocument.create(), page = doc.addPage([1, 1]);
  const image = doc.cos.allocateObject(cosStream(encoded, { compress: false, dict: cosDict({
    Subtype: cosName("Image"), Width: cosNumber(1), Height: cosNumber(1),
    ColorSpace: cosName("DeviceGray"), BitsPerComponent: cosNumber(1), Filter: cosName("JBIG2Decode"),
    DecodeParms: cosDict({ JBIG2Globals: doc.cos.allocateObject(cosStream(globals)) }),
  }) }));
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Im: image })); page.setRawContentStream("/Im Do");
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdfimagesCommands()).use(printfCommands());
  try {
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", doc.save());
    const listed = await shell.exec('images=$(pdfimages -list /in.pdf); printf "%s" "$images"');
    assert.equal(listed.exitCode, 0, listed.stderr); assert.equal(listed.stderr, "");
    assert.equal(listed.stdout.split("\n").length, 3); assert.ok(listed.stdout.includes("jbig2"));
    const extracted = await shell.exec("pdfimages -all -print-filenames /in.pdf /out");
    assert.deepEqual([extracted.exitCode, extracted.stdout, extracted.stderr], [0, "/out-000.jb2e\n", ""]);
    assert.deepEqual(await readFuseFile(fs, "/out-000.jb2e"), encoded);
    assert.deepEqual(await readFuseFile(fs, "/out-000.jb2g"), globals);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
