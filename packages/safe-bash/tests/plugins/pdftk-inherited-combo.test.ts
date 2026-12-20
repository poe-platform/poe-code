import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { pdftkCommands } from "../../src/commands/pdftk/index.js";

test("published pdftk selects and displays inherited combo options", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftkCommands());
  try {
    await mkdirFusePath(fs, "/scratch");
    const doc = PdfDocument.create(), page = doc.addPage([250, 80]);
    const parent = doc.cos.allocateObject(cosDict({
      FT: cosName("Ch"), Ff: cosNumber(1 << 17), T: cosString("address"),
      Opt: cosArray([["CA", "California"], ["NY", "New York"], ["TX", "Texas"]].map(pair => cosArray(pair.map(value => cosString(value))))),
    }));
    const field = doc.cos.allocateObject(cosDict({
      T: cosString("state"), Parent: parent, Subtype: cosName("Widget"),
      V: cosString("CA"), I: cosArray([cosNumber(0)]), DA: cosString("/Helvetica 12 Tf"),
      Rect: cosArray([10, 10, 240, 40].map(value => cosNumber(value))),
    }));
    dictSet(doc.cos.resolveDict(parent)!, "Kids", cosArray([field]));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([parent]) }));
    const input = doc.save(), data = new TextEncoder().encode("%FDF-1.2\n<< /Fields [<< /T (address.state) /V (NY) >>] >>");
    await writeFuseFile(fs, "/input.pdf", input); await writeFuseFile(fs, "/data.fdf", data);
    const result = await shell.exec("pdftk /input.pdf fill_form /data.fdf output /filled.pdf");
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    const output = PdfDocument.load(await readFuseFile(fs, "/filled.pdf")), dict = output.cos.resolveDict(field)!;
    const value = dictGet(dict, "V");
    assert.equal(value?.kind === "string" ? decodePdfString(value) : undefined, "NY");
    assert.deepEqual(output.cos.resolveArray(dictGet(dict, "I"))?.items.map(value => value.kind === "number" ? value.value : undefined), [1]);
    const appearance = output.cos.resolve(dictGet(output.cos.resolveDict(dictGet(dict, "AP"))!, "N"));
    assert.equal(appearance?.kind, "stream");
    if (appearance?.kind === "stream") assert.ok(new TextDecoder().decode(appearance.rawBytes).includes("(New York) Tj"));
    assert.equal(dictGet(dict, "Opt"), undefined);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    assert.deepEqual(await readFuseFile(fs, "/data.fdf"), data);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
