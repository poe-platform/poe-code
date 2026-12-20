import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice shrinks zero-offset scaled ODT lines", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
      `<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="Base" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-family="Arial" fo:font-size="18pt"/></style:style><style:style style:name="Small" style:family="paragraph" style:parent-style-name="Base" style:master-page-name="Standard"><style:text-properties style:text-position="0% 50%"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Small">ABC<text:line-break/>DEF</text:p><text:p text:style-name="Base">Next</text:p></office:text></office:body></office:document-content>`
    ), "styles.xml": new TextEncoder().encode(
      '<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:fo="fo"><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>'
    )});
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCDEFNext");
    for (const [index, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontSize, index < 6 ? 9 : 18);
      const baseline = index < 3 ? 62.45 : index < 6 ? 72.8 : 91.6;
      assert.ok(Math.abs(page.height - glyph.baselineY - baseline) < 0.01, `glyph ${index}: ${page.height - glyph.baselineY} != ${baseline}`);
    }
  } finally {await fs.destroy();}
});
