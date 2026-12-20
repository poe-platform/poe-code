import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice retains downward ODT character rotation and nested resets", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
    '<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text"><office:automatic-styles><style:style style:name="Down" style:family="text"><style:text-properties style:text-rotation-angle="270" style:text-rotation-scale="line-height"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-rotation-angle="0"/></style:style></office:automatic-styles><office:body><office:text><text:p>A<text:span text:style-name="Down">BC<text:span text:style-name="Off">D</text:span>E</text:span>F</text:p></office:text></office:body></office:document-content>'
  )});
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCDEF");
    for (const glyph of glyphs) assert.deepEqual(glyph.matrix.slice(0, 4), "BCE".includes(glyph.unicode) ? [0, -1, 1, 0] : [1, 0, 0, 1], glyph.unicode);
  } finally {await fs.destroy();}
});
