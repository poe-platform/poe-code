import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { qpdfCommands } from "../../src/commands/qpdf/index.js";

test("bundled qpdf rejects an invalid stream mode without overwriting the destination", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    const original = new TextEncoder().encode("KEEP");
    await writeFuseFile(fs, "/out.pdf", original);
    const result = await shell.exec("qpdf --empty --stream-data=invalid /out.pdf");
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("qpdf: --stream-data must be given as --stream-data={compress,preserve,uncompress}"));
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
    const valid = await shell.exec("qpdf --empty --stream-data=preserve /out.pdf");
    assert.equal(valid.exitCode, 0, valid.stderr);
    const pages = await shell.exec("qpdf --show-npages /out.pdf");
    assert.equal(pages.exitCode, 0, pages.stderr);
    assert.equal(pages.stdout, "0\n");
  } finally { await shell.dispose(); }
});

test("bundled qpdf reconstructs stale xref generations without losing metadata", async () => {
  const original = PdfDocument.create(); original.addPage([240, 120]);
  original.setMetadata({ title: "Final invoice", subject: "Reused metadata generation", author: "PDF audit" });
  const ref = original.cos.infoRef!, object = original.cos.objects.get(ref.objectNumber)!;
  original.cos.infoRef = { ...ref, generationNumber: 1 };
  original.cos.objects.set(ref.objectNumber, { ...object, generationNumber: 1 });
  const valid = new TextDecoder().decode(original.save());
  assert.ok(valid.includes("00001 n"));
  const damaged = new TextEncoder().encode(valid.replace("00001 n", "00000 n"));
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    await writeFuseFile(fs, "/in.pdf", damaged);
    await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
    const result = await shell.exec("qpdf /in.pdf --stream-data=preserve /out.pdf");
    assert.equal(result.exitCode, 3, result.stderr);
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"), { recovery: "strict" });
    assert.equal(output.getPageCount(), 1);
    assert.deepEqual(output.getPage(0).getMediaBox(), [0, 0, 240, 120]);
    for (const key of ["Title", "Subject", "Author"]) assert.equal(output.cos.getInfoString(key), original.cos.getInfoString(key));
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), damaged);
  } finally { await shell.dispose(); }
});
