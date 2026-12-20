import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdfinfoCommands } from "../../src/commands/pdfinfo/index.js";

it("bundled pdfinfo redirects class-derived attributes with direct overrides", async () => {
  const doc = PdfDocument.create(), page = doc.addPage();
  const root = cosDict({ Type: cosName("StructTreeRoot"), ClassMap: cosDict({
    center: cosDict({ O: cosName("Layout"), TextAlign: cosName("Center") }),
    spaced: cosDict({ O: cosName("Layout"), SpaceAfter: cosNumber(6) }),
  }) });
  const rootRef = doc.cos.allocateObject(root);
  dictSet(root, "K", doc.cos.allocateObject(cosDict({
    Type: cosName("StructElem"), S: cosName("P"), P: rootRef, Pg: page.ref,
    C: cosArray([cosName("center"), cosName("spaced")]),
    A: cosDict({ O: cosName("Layout"), TextAlign: cosName("Start") }),
  })));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot", rootRef);
  const input = doc.save(), fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(pdfinfoCommands());
  try {
    await writeFuseFile(fs, "/in.pdf", input);
    const result = await shell.exec("pdfinfo -struct-text /in.pdf > /report");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/report")),
      "P (block):\n   /TextAlign /Start\n   /SpaceAfter 6\n");
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
