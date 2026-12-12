import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, pdftkCommands, qpdfCommands } from "../../src/index.js";

for (const [strength, revision, bits] of [["40bit", 2, 40], ["128bit", 3, 128]] as const) {
  test(`published pdftk preserves explicit ${strength} encryption through Shell`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(pdftkCommands());
    try {
      const input = PdfDocument.create();
      input.addPage().drawText("Protected", { x: 20, y: 30 });
      await writeFuseFile(fs, "/in.pdf", input.save());
      const result = await shell.exec(`pdftk /in.pdf output /out.pdf user_pw reader owner_pw owner encrypt_${strength}`);
      assert.equal(result.exitCode, 0, result.stderr);
      const bytes = await readFuseFile(fs, "/out.pdf");
      for (const password of ["reader", "owner"]) {
        const output = PdfDocument.load(bytes, { password });
        assert.equal(output.cos.encryption?.revision, revision);
        assert.equal(output.cos.encryption!.fileKey.length * 8, bits);
        assert.ok(output.extractText().includes("Protected"));
      }
      assert.throws(() => PdfDocument.load(bytes, { password: "wrong" }));
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

test("published qpdf rotates widget appearances with the page through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(qpdfCommands());
  try {
    const input = PdfDocument.create();
    const page = input.addPage({ width: 300, height: 200 });
    page.setRotation(90);
    const appearance = input.cos.allocateObject(cosStream(cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"),
      BBox: cosArray([0, 0, 80, 20].map(value => cosNumber(value))),
    }), new TextEncoder().encode("1 0 0 rg 0 0 60 10 re f\n")));
    const widget = input.cos.allocateObject(cosDict({
      Type: cosName("Annot"), Subtype: cosName("Widget"), FT: cosName("Tx"),
      T: cosString("name"), V: cosString("Keep me"), F: cosNumber(4),
      Rect: cosArray([150, 70, 230, 90].map(value => cosNumber(value))), AP: cosDict({ N: appearance }),
    }));
    dictSet(page.dict, "Annots", cosArray([widget]));
    dictSet(input.cos.resolveDict(input.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([widget]) }));
    await writeFuseFile(fs, "/in.pdf", input.save());
    const result = await shell.exec("qpdf /in.pdf --flatten-rotation /out.pdf");
    assert.equal(result.exitCode, 0, result.stderr);
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    assert.equal(output.getPage(0).getRotation(), 0);
    const annotations = output.cos.resolve(dictGet(output.getPage(0).dict, "Annots"));
    assert.equal(annotations?.kind, "array");
    if (annotations?.kind !== "array") throw new Error("Missing widget");
    const field = output.cos.resolveDict(annotations.items[0])!;
    assert.partialDeepStrictEqual(dictGet(field, "Rect"), { kind: "array", items: [70, 70, 90, 150].map(value => ({ kind: "number", value })) });
    const appearances = output.cos.resolveDict(dictGet(field, "AP"))!;
    const saved = output.cos.resolve(dictGet(appearances, "N"));
    assert.equal(saved?.kind, "stream");
    if (saved?.kind !== "stream") throw new Error("Missing widget appearance");
    assert.partialDeepStrictEqual(dictGet(saved.dict, "Matrix"), { kind: "array", items: [0, -1, 1, 0, 0, 300].map(value => ({ kind: "number", value })) });
    assert.deepEqual(output.getFormFields(), input.getFormFields());
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
