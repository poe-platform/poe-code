import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "@poe-code/pdf-ast";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { pdfinfoCommands } from "../../src/commands/pdfinfo/index.js";

it("selects tagged Form text through shell execution and substitution", async () => {
  const doc = PdfDocument.create(), page = doc.addPage();
  const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }));
  const resources = cosDict({ Font: cosDict({ F1: font }) });
  page.setRawContentStream("/Fm Do /P << /MCID 0 >> BDC BT /F1 12 Tf 72 700 Td (page) Tj ET EMC");
  const form = doc.cos.allocateObject(cosStream(new TextEncoder().encode("/P << /MCID 0 >> BDC BT /F1 12 Tf 10 50 Td (form) Tj ET EMC"), { dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 100, 100].map(value => cosNumber(value))),
    Resources: resources, StructParents: cosNumber(1),
  }) }));
  dictSet(page.getResourcesDict(), "Font", cosDict({ F1: font }));
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Fm: form }));
  dictSet(page.dict, "StructParents", cosNumber(0));
  const root = cosDict({ Type: cosName("StructTreeRoot") });
  const rootRef = doc.cos.allocateObject(root);
  const paragraph = doc.cos.allocateObject(cosDict({
    Type: cosName("StructElem"), S: cosName("P"), P: rootRef, Pg: page.ref,
    K: cosArray([cosDict({ Type: cosName("MCR"), MCID: cosNumber(0), Stm: form }), cosNumber(0)]),
  }));
  dictSet(root, "K", paragraph);
  dictSet(root, "ParentTree", cosDict({ Nums: cosArray([
    cosNumber(0), cosArray([paragraph]), cosNumber(1), cosArray([paragraph]),
  ]) }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot", rootRef);
  const input = doc.save(), fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(pdfinfoCommands()).use(printfCommands());
  try {
    await writeFuseFile(fs, "/in.pdf", input);
    for (const script of ["pdfinfo -struct-text /in.pdf", 'printf "%s\\n" "$(pdfinfo -struct-text /in.pdf)"']) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, 'P (block)\n  "form"\n  "page"\n', ""]);
    }
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    await assert.rejects(readFuseDirectory(fs, "/tmp"), { code: "ENOENT" });
  } finally { await shell.dispose(); await fs.destroy(); }
});
