import assert from "node:assert/strict";
import { test } from "node:test";
import { cosArray, cosDict, cosName, cosNumber, cosRef, cosStream, serializeCosDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { diffpdfCommands } from "../../src/commands/diffpdf/index.js";

function unicodeHyphenPdf(codepoint: string) {
  return serializeCosDocument({ rootRef: cosRef(1), objects: [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }) },
    { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(1), Kids: cosArray([cosRef(3)]) }) },
    { objectNumber: 3, generationNumber: 0, value: cosDict({ Type: cosName("Page"), Parent: cosRef(2),
      MediaBox: cosArray([0, 0, 100, 100].map(value => cosNumber(value))), Contents: cosRef(4),
      Resources: cosDict({ Font: cosDict({ F1: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"),
        BaseFont: cosName("Helvetica"), ToUnicode: cosRef(5) }) }) }) }) },
    { objectNumber: 4, generationNumber: 0, value: cosStream(new TextEncoder().encode("BT /F1 10 Tf 10 50 Td (a-b) Tj ET")) },
    { objectNumber: 5, generationNumber: 0, value: cosStream(new TextEncoder().encode(
      `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Hyphen def /CMapType 2 def
1 begincodespacerange <00> <ff> endcodespacerange
3 beginbfchar <61> <0061> <2d> <${codepoint}> <62> <0062> endbfchar
endcmap CMapName currentdict /CMap defineresource pop end end`,
    )) },
  ] });
}

test("bundled diffpdf canonicalizes ToUnicode text while retaining literal layout and inputs", async () => {
  const unicode = unicodeHyphenPdf("2010"), ascii = unicodeHyphenPdf("002d");
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(diffpdfCommands());
  try {
    await writeFuseFile(fs, "/a.pdf", unicode); await writeFuseFile(fs, "/b.pdf", ascii);
    const equal = await shell.exec("diffpdf --text --details /a.pdf /b.pdf");
    assert.deepEqual({ exitCode: equal.exitCode, stdout: equal.stdout, stderr: equal.stderr }, { exitCode: 0, stdout: "", stderr: "" });
    const alias = await shell.exec("pdfdiff --characters /a.pdf /b.pdf");
    assert.deepEqual({ exitCode: alias.exitCode, stdout: alias.stdout, stderr: alias.stderr }, { exitCode: 0, stdout: "", stderr: "" });
    const layout = await shell.exec("diffpdf --layout /a.pdf /b.pdf");
    assert.deepEqual({ exitCode: layout.exitCode, stdout: layout.stdout, stderr: layout.stderr },
      { exitCode: 1, stdout: "Page 1 differs (layout)\n", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/a.pdf"), unicode);
    assert.deepEqual(await readFuseFile(fs, "/b.pdf"), ascii);
  } finally { await shell.dispose(); await fs.destroy(); }
});
