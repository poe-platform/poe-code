import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, pdftkCommands } from "../../src/index.js";

test("published pdftk fills Type3 form text and preserves output on an unsupported glyph", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftkCommands());
  try {
    await mkdirFusePath(fs, "/scratch");
    const doc = PdfDocument.create(), page = doc.addPage([120, 60]);
    const glyph = doc.cos.allocateObject(cosStream(new TextEncoder().encode("600 0 0 0 500 700 d1 0 0 500 700 re f")));
    const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type3"),
      FontMatrix: cosArray([0.001, 0, 0, 0.001, 0, 0].map(n => cosNumber(n))), FontBBox: cosArray([0, 0, 500, 700].map(n => cosNumber(n))),
      Encoding: cosDict({ Differences: cosArray([cosNumber(40), cosName("uni0391"), cosName("uni0392")]) }),
      FirstChar: cosNumber(40), LastChar: cosNumber(41), Widths: cosArray([cosNumber(600), cosNumber(600)]),
      CharProcs: cosDict({ uni0391: glyph, uni0392: glyph }), Resources: cosDict({}) }));
    const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("name"), Subtype: cosName("Widget"), Rect: cosArray([10, 10, 110, 40].map(n => cosNumber(n))) }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]), DA: cosString("/Custom 12 Tf"), DR: cosDict({ Font: cosDict({ Custom: font }) }) }));
    const input = doc.save(); await writeFuseFile(fs, "/input.pdf", input);
    await writeFuseFile(fs, "/values.xfdf", new TextEncoder().encode('<xfdf><fields><field name="name"><value>ΑΒ</value></field></fields></xfdf>'));
    const command = "pdftk /input.pdf fill_form /values.xfdf output /filled.pdf flatten";
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/filled.pdf");
    assert.equal(PdfDocument.load(output).extractText().trim(), "ΑΒ");
    await writeFuseFile(fs, "/values.xfdf", new TextEncoder().encode('<xfdf><fields><field name="name"><value>漢</value></field></fields></xfdf>'));
    const failure = await shell.exec(command);
    assert.equal(failure.exitCode, 1); assert.equal(failure.stdout, ""); assert.match(failure.stderr, /cannot encode "漢"/);
    assert.deepEqual(await readFuseFile(fs, "/filled.pdf"), output);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally {
    await shell.dispose(); await fs.destroy();
  }
});
