import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdfimagesCommands } from "../../src/commands/pdfimages/index.js";

test("bundled pdfimages preserves owner authentication and copy restrictions", async () => {
  const doc = PdfDocument.create();
  doc.addPage([10, 10]).drawImage(doc.embedRgbImage(1, 1, Uint8Array.of(12, 34, 56)), { x: 0, y: 0, width: 1, height: 1 });
  const input = doc.save({ encrypt: { revision: 3, ownerPassword: "owner", userPassword: "reader", permissions: { copy: false } } });
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(pdfimagesCommands());
  try {
    await mkdirFusePath(fs, "/tmp");
    await writeFuseFile(fs, "/in.pdf", input);
    const extracted = await shell.exec("pdfimages -opw owner -upw wrong -png /in.pdf /out");
    assert.deepEqual([extracted.exitCode, extracted.stdout, extracted.stderr], [0, "", ""]);
    assert.deepEqual([...decodePng(await readFuseFile(fs, "/out-000.png")).data], [12, 34, 56, 255]);
    const listed = await shell.exec("images=$(pdfimages -opw owner -upw wrong -list /in.pdf)");
    assert.equal(listed.exitCode, 0);
    assert.equal(listed.stderr, "");
    assert.equal(listed.stdout, "");
    const denied = await shell.exec("images=$(pdfimages -upw reader -list /in.pdf)");
    assert.deepEqual([denied.exitCode, denied.stdout, denied.stderr], [3, "", "Permission Error: Copying of images from this document is not allowed.\n"]);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
