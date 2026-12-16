import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosStream, dictGet, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, pdftkCommands } from "../../src/index.js";

test("published pdftk assembles XFA pages through Shell", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(pdftkCommands());
  try {
    const source = PdfDocument.create(); source.addPage().drawText("Form page", { x: 20, y: 30 });
    dictSet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([]), XFA: source.cos.allocateObject(cosStream(new TextEncoder().encode('<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"/>'), { compress: false })) }));
    const input = source.save(); await writeFuseFile(fs, "/in.pdf", input);
    const result = await shell.exec("pdftk /in.pdf cat 1 output /out.pdf drop_xfa");
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    assert.equal(output.pageCount, 1); assert.equal(output.extractText().trim(), "Form page");
    assert.equal(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"), undefined);
  } finally { await shell.dispose(); await fs.destroy(); }
});
