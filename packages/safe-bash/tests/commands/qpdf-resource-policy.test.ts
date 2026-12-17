import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosDict, cosName, dictGet, dictSet } from "@poe-code/pdf-ast";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, qpdfCommands } from "../../src/index.js";

test("qpdf shell selection prunes unused shared resources by default", async () => {
  const input = PdfDocument.create();
  const font = input.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier") }));
  const resources = input.cos.allocateObject(cosDict({ Font: cosDict({ Unused: font }) }));
  for (let i = 0; i < 2; i++) {
    const page = input.addPage();
    page.setRawContentStream("q Q");
    dictSet(page.dict, "Resources", resources);
  }
  const bytes = input.save(), fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    await writeFuseFile(fs, "/in.pdf", bytes);
    for (const preserve of [false, true]) {
      const result = await shell.exec(`qpdf /in.pdf --pages . 1 -- ${preserve ? "--preserve-unreferenced-resources " : ""}/out.pdf`);
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
      const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
      assert.equal(output.getPageCount(), 1);
      assert.equal(Boolean(dictGet(output.getPage(0).getResourcesDict(), "Font")), preserve);
    }
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), bytes);
    assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
