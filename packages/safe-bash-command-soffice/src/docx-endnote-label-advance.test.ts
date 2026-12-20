import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-endnote-label-advance.json" with {type: "json"};

function fixture(family: string, size: number, mode: string) {
  const numbering = mode === "default" ? "" : `<w:endnotePr><w:numFmt w:val="${mode === "decimal10" ? "decimal" : "lowerRoman"}"/><w:numStart w:val="${mode === "decimal10" ? 10 : 4}"/></w:endnotePr>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body</w:t><w:endnoteReference w:id="1"/></w:r></w:p><w:sectPr>${numbering}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="endnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="ParityNoteParagraph"><w:name w:val="ParityNoteParagraph"/><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr></w:style></w:styles>`,
    "word/endnotes.xml": `<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:endnote w:id="-1" w:type="separator"><w:p><w:r><w:separator/></w:r></w:p></w:endnote><w:endnote w:id="0" w:type="continuationSeparator"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote><w:endnote w:id="1"><w:p><w:pPr><w:pStyle w:val="ParityNoteParagraph"/></w:pPr><w:r><w:endnoteRef/></w:r><w:r><w:t>tttttttt</w:t></w:r></w:p></w:endnote></w:endnotes>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const retained = route === "command" || route === "file";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  } finally {await fs.destroy();}
}

// Recorded Matbee LibreOffice WASM 2.7.2 glyphs. The matrix contains nine
// corrected boundaries and nine controls per renderer, including multi-digit
// labels, Roman numerals, fractional sizes and monospaced fonts.
for (const route of ["command", "sync", "async", "file"] as const)
for (const sample of route === "command" || route === "sync" ? reference : reference.slice(0, 1))
it(`rounds the generated endnote label advance: ${sample.family} ${sample.size} ${sample.mode} (${route})`, async () => {
  const pdf = await convert(fixture(sample.family, sample.size, sample.mode), route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(display.glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of display.glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color], [expected.c, expected.font, expected.size, expected.color]);
    assert.ok(Math.abs(glyph.matrix[4] - expected.xy[0]!) < 0.0001, `glyph ${index} (${glyph.unicode}) x: ${glyph.matrix[4]} != ${expected.xy[0]}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - expected.xy[1]!) < 0.0001, `glyph ${index} baseline`);
  }
});
