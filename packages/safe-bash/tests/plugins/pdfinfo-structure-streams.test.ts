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
  page.setRawContentStream("/P << /MCID 0 >> BDC BT (page) Tj ET EMC");
  const form = doc.cos.allocateObject(cosStream(new TextEncoder().encode("/P << /MCID 0 >> BDC BT (form) Tj ET EMC"), { dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 100, 100].map(value => cosNumber(value))),
  }) }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot", cosDict({ K: cosDict({
    S: cosName("P"), Pg: page.ref,
    K: cosArray([cosDict({ Type: cosName("MCR"), MCID: cosNumber(0), Stm: form }), cosNumber(0)]),
  }) }));
  const input = doc.save(), fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(pdfinfoCommands()).use(printfCommands());
  try {
    await writeFuseFile(fs, "/in.pdf", input);
    for (const script of ["pdfinfo -struct-text /in.pdf", 'printf "%s\\n" "$(pdfinfo -struct-text /in.pdf)"']) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, 'P (block)\n  "form"\n  "page"\n', ""]);
    }
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
