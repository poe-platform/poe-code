import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice retains zero-scale ODT font fallback and baseline offsets", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
      `<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="24pt" style:text-position="25% 0%"/></style:style><style:style style:name="Normal" style:family="text"><style:text-properties style:text-position="0% 100%"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">A<text:span text:style-name="Normal">B</text:span>C</text:p></office:text></office:body></office:document-content>`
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
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.fontSize]), [["A", 12], ["B", 24], ["C", 12]]);
    assert.equal(glyphs[0]!.baselineY, glyphs[2]!.baselineY);
    assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[1]!.baselineY - 6.9) < 0.01);
  } finally {await fs.destroy();}
});
