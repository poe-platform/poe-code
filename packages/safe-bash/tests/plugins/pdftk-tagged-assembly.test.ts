import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosRef, dictGet, dictSet } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, pdftkCommands } from "../../src/index.js";

test("published pdftk extracts a tagged page with missing structure trees", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftkCommands());
  try {
    await mkdirFusePath(fs, "/scratch");
    const source = PdfDocument.create();
    source.addPage().drawText("Omitted page", { x: 20, y: 30 });
    const page = source.addPage(); page.drawText("Selected page", { x: 20, y: 30 });
    dictSet(page.dict, "StructParents", cosNumber(16));
    dictSet(source.cos.resolveDict(source.cos.rootRef)!, "StructTreeRoot", source.cos.allocateObject(cosDict({ Type: cosName("StructTreeRoot"), IDTree: cosRef(9998), ParentTree: cosRef(9999) })));
    dictSet(source.cos.resolveDict(source.cos.rootRef)!, "MarkInfo", cosDict({ Marked: { kind: "boolean", value: true } }));
    dictSet(page.dict, "Annots", cosArray([source.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"), Rect: cosArray([0, 0, 20, 20].map(value => cosNumber(value))), StructParent: cosNumber(17) }))]));
    const input = source.save(); await writeFuseFile(fs, "/in.pdf", input);
    const result = await shell.exec("pdftk /in.pdf cat 2 output /out.pdf");
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    assert.equal(output.pageCount, 1); assert.equal(output.extractText().trim(), "Selected page");
    assert.equal(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "StructTreeRoot"), undefined);
    assert.equal(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "MarkInfo"), undefined);
    assert.equal(output.cos.resolveArray(dictGet(output.getPage(0).dict, "Annots"))!.items.length, 1);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
