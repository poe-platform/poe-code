import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { pdftkCommands } from "../../src/commands/pdftk/index.js";

for (const operation of ["stamp", "background", "multistamp", "multibackground"]) test(`published pdftk clips ${operation} to the source page`, async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftkCommands());
  try {
    await mkdirFusePath(fs, "/scratch");
    const target = PdfDocument.create(), source = PdfDocument.create();
    for (let i = 0; i < 3; i++) target.addPage([200, 300]);
    source.addPage([100, 100]).setRawContentStream("0 0 1 rg 10 -10 80 120 re f\n");
    const input = target.save(), stamp = source.save();
    await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/source.pdf", stamp);
    const result = await shell.exec(`pdftk /in.pdf ${operation} /source.pdf output /out.pdf`);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    assert.equal(output.pageCount, 3);
    for (const page of output.getPages()) {
      const bitmap = page.renderToBitmap({ scale: 1 });
      for (const [y, color] of [[40, [255, 255, 255]], [60, [0, 0, 255]], [240, [0, 0, 255]], [260, [255, 255, 255]]] as const) {
        const offset = (y * bitmap.width + 100) * 4;
        assert.deepEqual([...bitmap.data.slice(offset, offset + 3)], color);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input); assert.deepEqual(await readFuseFile(fs, "/source.pdf"), stamp);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
