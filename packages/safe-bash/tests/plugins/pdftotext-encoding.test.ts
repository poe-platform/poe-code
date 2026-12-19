import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosDict, cosName, cosStream, dictSet } from "@poe-code/pdf-ast";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftotextCommands } from "../../src/commands/pdftotext/index.js";

test("published PDF commands preserve Symbol and UTF-16 bytes through shell output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftotextCommands());
  try {
    const doc = PdfDocument.create(), page = doc.addPage();
    const cmap = doc.cos.allocateObject(cosStream(new TextEncoder().encode(
      "1 begincodespacerange <00> <ff> endcodespacerange 2 beginbfchar <61> <03b1> <62> <221e> endbfchar"
    )));
    const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), ToUnicode: cmap }));
    dictSet(page.getResourcesDict(), "Font", cosDict({ F1: font }));
    page.setRawContentStream("BT /F1 12 Tf 72 700 Td (ab) Tj ET");
    const input = doc.save();
    await writeFuseFile(fs, "/in.pdf", input);
    const result = await shell.exec("pdftotext -raw -nopgbrk -enc Symbol /in.pdf - > /out.txt && pdftotext -raw -nopgbrk -enc UTF-16 /in.pdf - > /unicode.txt && pdftohtml -i -xml -enc UTF-8 /in.pdf /out.xml");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Page-1\n");
    assert.equal(result.stderr, "");
    assert.deepEqual([...await readFuseFile(fs, "/out.txt")], [0x61, 0xa5]);
    assert.equal(new TextDecoder("utf-16be", { fatal: true }).decode(await readFuseFile(fs, "/unicode.txt")), "α∞");
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(await readFuseFile(fs, "/out.xml"));
    assert.ok(xml.includes('encoding="UTF-8"'), xml);
    assert.ok(xml.includes(">α∞</text>"));
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    await assert.rejects(readFuseDirectory(fs, "/scratch"), { code: "ENOENT" });
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
