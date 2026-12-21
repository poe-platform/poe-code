import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(family: string) {
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>
      <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/>
      <style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
      <style:style style:name="Italic" style:family="text"><style:text-properties fo:font-style="italic"/></style:style>
      <style:style style:name="Sans" style:family="text"><style:text-properties fo:font-family="Helvetica"/></style:style>
      <style:style style:name="Serif" style:family="text"><style:text-properties fo:font-family="Times-Roman"/></style:style>
      </office:automatic-styles><office:body><office:text><table:table><table:table-column/><table:table-row><table:table-cell><text:p text:style-name="Child">R<text:span text:style-name="Bold">B<text:span text:style-name="Italic">X</text:span>B</text:span><text:span text:style-name="Italic">I</text:span>R<text:span text:style-name="Sans">H</text:span><text:span text:style-name="Serif">T</text:span>R</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:font-face-decls><style:font-face style:name="Authored" svg:font-family="'${family}'"/></office:font-face-decls><office:styles>
      <style:style style:name="Parent" style:family="paragraph"><style:text-properties ${family ? 'style:font-name="Authored"' : ""} fo:font-size="12pt"/></style:style>
      </office:styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, format = "pdf", file = false, extension = "odt") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${extension}`, input);
    const args = ["--headless", "--convert-to", format, `/input.${extension}`];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, `/input.${extension}`), input);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

for (const [family, physical] of [["Arial", "LiberationSans"], ["Helvetica", "LiberationSans"], ["lIBeration Sans", "LiberationSans"], ["Times New Roman", "LiberationSerif"]] as const)
it(`selects all physical ${family} faces through inherited font aliases and scoped runs`, async () => {
  const pdf = PdfDocument.load(await convert(document(family))), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  assert.equal(glyphs.map(g => g.unicode).join(""), "RBXBIRHTR");
  assert.deepEqual(glyphs.map(g => g.fontName), [physical, `${physical}-Bold`, `${physical}-BoldItalic`, `${physical}-Bold`, `${physical}-Italic`, physical, "LiberationSans", "Times-Roman", physical]);
  assert.ok(glyphs.every(g => g.fontSize === 12 && g.baselineY === glyphs[0]!.baselineY));
});

it("preserves authored table families in editable exports and keeps file SDK parity", async () => {
  const input = document("Times New Roman");
  assert.deepEqual(await convert(input, "pdf", true), await convert(input));
  const docx = await convert(input, "docx"), entries = readZipArchiveEntries(docx);
  const xml = new TextDecoder().decode(entries.get("word/document.xml"));
  assert.ok(xml.includes('w:ascii="Times New Roman"'));
  assert.ok(xml.includes('w:ascii="Helvetica"'));
  assert.ok(xml.includes('w:ascii="Times-Roman"'));
  // DOCX has its own physical-font selection; table provenance must survive it.
  const glyphs = PdfDocument.load(await convert(docx, "pdf", false, "docx")).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "RBXBIRHTR");
});

for (const [family, fonts] of [
  ...["sans-serif", "Unavailable", "Helvetica Neue", "Liberation Sans Unknown"].map(family => [family, ["Helvetica", "Helvetica-Bold", "Helvetica-BoldOblique", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica"]] as const),
  ["Times-Roman", ["Times-Roman", "Times-Bold", "Times-BoldItalic", "Times-Bold", "Times-Italic", "Times-Roman"]],
  ["", ["Helvetica", "Helvetica-Bold", "Helvetica-BoldOblique", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica"]]
] as const) it(`keeps generic/default table font selection: ${family || "default"}`, async () => {
  const glyphs = PdfDocument.load(await convert(document(family))).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "RBXBIRHTR");
  assert.deepEqual(glyphs.map(g => g.fontName), [...fonts, "LiberationSans", "Times-Roman", fonts[0]]);
});
