import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

// Recorded Matbee LibreOffice WASM 2.7.2: default Carlito number portions,
// with Arial note text. Only the complete label advance is rounded.
for (const route of ["command", "sync"] as const)
for (const [name, definitions, font, labelSize, advance] of [
  ["empty styles", "", "Carlito-Regular", 11, 5.6],
  ["empty defaults", '<w:docDefaults/>', "Carlito-Regular", 11, 5.6],
  ["empty run defaults", '<w:docDefaults><w:rPrDefault/></w:docDefaults>', "LiberationSerif", 10, 5],
  ["empty properties", '<w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults>', "LiberationSerif", 10, 5],
  ["color only", '<w:docDefaults><w:rPrDefault><w:rPr><w:color w:val="3466A3"/></w:rPr></w:rPrDefault></w:docDefaults>', "LiberationSerif", 10, 5],
  ["default 10pt", '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults>', "LiberationSerif", 10, 5],
  ["default 14pt", '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="28"/></w:rPr></w:rPrDefault></w:docDefaults>', "LiberationSerif", 14, 7],
  ["Normal 14pt", '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="28"/></w:rPr></w:style>', "Carlito-Regular", 14, 7.1]
] as const)
for (const direct of [undefined, 11, 18])
it(`rounds the default footnote label with ${name}, direct size ${direct} (${route})`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const properties = `<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:color w:val="3466A3"/>${direct === undefined ? "" : `<w:sz w:val="${direct * 2}"/>`}`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:rPr>${properties}</w:rPr><w:t>Body</w:t></w:r><w:r><w:rPr>${properties}</w:rPr><w:footnoteReference w:id="2"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="3600" w:bottom="3600"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>',
    "word/styles.xml": `<w:styles xmlns:w="${w}">${definitions}</w:styles>`,
    "word/footnotes.xml": `<w:footnotes xmlns:w="${w}"><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:rPr>${properties}</w:rPr><w:t>Note</w:t></w:r></w:p></w:footnote></w:footnotes>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.slice(-5), label = glyphs[0]!, body = glyphs[1]!;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "1Note");
    assert.equal(label.fontName.split("+").at(-1), font);
    assert.equal(label.fontSize, labelSize);
    assert.equal(body.fontSize, direct ?? labelSize);
    assert.ok(Math.abs(label.matrix[4] - 54.1) < 0.0001);
    assert.ok(Math.abs(body.matrix[4] - label.matrix[4] - advance) < 0.0001, `label advance: ${body.matrix[4] - label.matrix[4]}, expected ${advance}`);
  } finally {await fs.destroy();}
});
