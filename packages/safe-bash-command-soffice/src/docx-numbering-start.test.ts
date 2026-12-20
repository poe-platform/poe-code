import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

// Recorded LibreOffice WASM 2.7.2 (LibreOfficeDev 24.8.8.0.0) decimal labels.
// NumberingManager.cxx, ListLevel::GetLevelProperties: missing starts default to zero.
const parts = {
  "word/document.xml": '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Body</w:t></w:r></w:p><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>',
  "word/styles.xml": '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>',
  "word/numbering.xml": '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1)"/><w:suff w:val="space"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/><w:u w:val="none"/></w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
  "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>',
  "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  "word/_rels/document.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>'
};
const cases = [
  {name: "omitted", start: undefined, override: undefined, labels: ["0", "1"]},
  {name: "explicit zero", start: 0, override: undefined, labels: ["0", "1"]},
  {name: "explicit one", start: 1, override: undefined, labels: ["1", "2"]},
  {name: "explicit nine", start: 9, override: undefined, labels: ["9", "10"]},
  {name: "override nine", start: undefined, override: 9, labels: ["9", "10"]}
];
for (const route of ["command", "sync"] as const) for (const sample of cases) it(`preserves recorded decimal starts: ${sample.name} (${route})`, async () => {
  const numbering = parts["word/numbering.xml"].replace('<w:lvl w:ilvl="0">', `<w:lvl w:ilvl="0">${sample.start === undefined ? "" : `<w:start w:val="${sample.start}"/>`}`)
    .replace("</w:num>", `${sample.override === undefined ? "" : `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="${sample.override}"/></w:lvlOverride>`}</w:num>`);
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({...parts, "word/numbering.xml": numbering}).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get("/input.docx"), original);
    output = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      output = await readFuseFile(fs, "/output/input.pdf");
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.labels.map(label => `${label})Body`).join(""));
  for (const [row, label] of sample.labels.entries()) {
    const offset = row === 0 ? 0 : sample.labels[0]!.length + 5;
    for (const [index, character] of [...label + ")Body"].entries()) {
      const glyph = glyphs[offset + index]!, marker = index <= label.length;
      const x = marker ? 90.1 + index * 8.4 : 8.4 * (label.length - 1) + [115.3, 123.292, 129.964, 136.636][index - label.length - 1]!;
      assert.equal(glyph.unicode, character);
      assert.equal(glyph.fontName, marker ? "LiberationMono" : "LiberationSans");
      assert.equal(glyph.fontSize, marker ? 14 : 12);
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.001);
      assert.ok(Math.abs(glyph.baselineY - [708.35, 692.5][row]!) < 0.001);
    }
  }
});
