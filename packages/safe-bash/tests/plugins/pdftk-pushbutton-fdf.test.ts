import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { pdftkCommands } from "../../src/commands/pdftk/index.js";

test("published pdftk preserves a valueless pushbutton through FDF export and import", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftkCommands());
  try {
    await mkdirFusePath(fs, "/scratch");
    const doc = PdfDocument.create(), page = doc.addPage([100, 60]);
    const appearance = doc.cos.allocateObject(cosStream(new TextEncoder().encode("q 0.8 g 0 0 60 20 re f Q"), {
      dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 60, 20].map(value => cosNumber(value))) }),
    }));
    const field = doc.cos.allocateObject(cosDict({ FT: cosName("Btn"), Ff: cosNumber(65536), T: cosString("reset"), Subtype: cosName("Widget"),
      Rect: cosArray([10, 10, 70, 30].map(value => cosNumber(value))), AP: cosDict({ N: appearance }), A: cosDict({ S: cosName("ResetForm") }) }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
    const input = doc.save(); await writeFuseFile(fs, "/input.pdf", input);
    const exported = await shell.exec("pdftk /input.pdf generate_fdf output /data.fdf");
    assert.equal(exported.exitCode, 0, exported.stderr); assert.equal(exported.stderr, "");
    const data = await readFuseFile(fs, "/data.fdf");
    assert.ok(new TextDecoder().decode(data).includes("<< /T (reset) /V / >>"));
    const filled = await shell.exec("pdftk /input.pdf fill_form /data.fdf output /filled.pdf");
    assert.equal(filled.exitCode, 0, filled.stderr); assert.equal(filled.stderr, "");
    const output = PdfDocument.load(await readFuseFile(fs, "/filled.pdf")), button = output.cos.resolveDict(field)!;
    assert.equal(dictGet(button, "V"), undefined); assert.equal(dictGet(button, "AS"), undefined);
    const action = dictGet(output.cos.resolveDict(dictGet(button, "A"))!, "S");
    assert.equal(action?.kind === "name" ? action.decoded : undefined, "ResetForm");
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input); assert.deepEqual(await readFuseFile(fs, "/data.fdf"), data);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
