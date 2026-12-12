import assert from "node:assert/strict";
import { it } from "node:test";
import { createStoredZipArchive, runSofficeCli } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";
import { rtfTextSteps } from "./rtf-text.js";
import { docxFontFamilies } from "./docx-run-font.js";

const encoder = new TextEncoder();
function runs(bytes: Uint8Array) {
  const groups = new Map<number, number>(), fonts = new Map<number, number>();
  const result: [string, string | undefined][] = [];
  const parser = rtfTextSteps(bytes.length);
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "font-write") fonts.set(event.index, event.value);
    else if (event.kind === "text" && event.value !== "\n") result.push([event.value, docxFontFamilies[fonts.get(event.font) ?? 0]]);
    step = parser.next(value);
  }
  return result;
}
const run = (text: string, font?: string) => `<w:r>${font ? `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr>` : ""}<w:t>${text}</w:t></w:r>`;
async function convert(body: string, styles = "", parts: Record<string, string> = {}) {
  const source = createStoredZipArchive(Object.fromEntries(Object.entries({ ...docxMetadata,
    "word/document.xml": docxDocumentPrefix + body + docxDocumentSuffix,
    "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`, ...parts
  }).map(([name, text]) => [name, encoder.encode(text)])));
  const files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), source);
  return files.get("/input.rtf")!;
}
for (const [font, family] of [["Arial", "Helvetica"], ["Calibri", "Carlito"], ["Cambria", "Caladea"]]) {
  it(`retains authored ${font} through the RTF font table and run selections`, async () => {
    const output = await convert(`<w:p>${run("Text", font)}</w:p>`);
    assert.ok(new TextDecoder().decode(output).includes(`${font};`));
    assert.deepEqual(runs(output), [..."Text"].map(char => [char, family]));
  });
}
it("retains mixed families and resets to inherited document and paragraph defaults", async () => {
  const output = await convert(`<w:p>${run("A")}${run("B", "Calibri")}${run("C")}</w:p><w:p><w:pPr><w:pStyle w:val="Derived"/></w:pPr>${run("D")}${run("E", "Arial")}${run("F")}</w:p>`,
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr></w:rPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:rFonts w:ascii="Cambria"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Base"/></w:style>');
  assert.deepEqual(runs(output), [["A", "Helvetica"], ["B", "Carlito"], ["C", "Helvetica"], ["D", "Caladea"], ["E", "Helvetica"], ["F", "Caladea"]]);
});

it("resolves character styles and Latin theme defaults before writing RTF selections", async () => {
  const output = await convert('<w:p>' + run("A") + '<w:r><w:rPr><w:rStyle w:val="Accent"/></w:rPr><w:t>B</w:t></w:r>' + run("C") + '</w:p>',
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/></w:rPr></w:rPrDefault></w:docDefaults>' +
    '<w:style w:type="character" w:styleId="Base"><w:rPr><w:rFonts w:asciiTheme="majorHAnsi"/></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="Accent"><w:basedOn w:val="Base"/></w:style>', {
      "word/_rels/document.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>',
      "word/theme/theme1.xml": '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Cambria"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>'
    });
  assert.deepEqual(runs(output), [["A", "Carlito"], ["B", "Caladea"], ["C", "Carlito"]]);
});
it("preserves Unicode and font switches across storage chunks", async () => {
  const text = "é".repeat(8191) + "😀";
  const output = await convert(`<w:p>${run(text, "Arial")}${run("B", "Calibri")}${run("C")}</w:p>`);
  assert.deepEqual(runs(output), [...text].map(char => [char, "Helvetica"]).concat([["B", "Carlito"], ["C", "Helvetica"]]));
});

for (const [font, family] of [["Courier New", "Courier"], ["Times New Roman", "Times New Roman"], ["Arial", "Helvetica"]]) {
  it(`declares table-only ${font} and preserves the Arial control`, async () => {
    const output = await convert(`<w:tbl><w:tr><w:tc><w:p>${run("A", font)}</w:p></w:tc><w:tc><w:p>${run("B", "Arial")}</w:p></w:tc></w:tr></w:tbl>`);
    assert.ok(new TextDecoder().decode(output).includes(`${font};`));
    assert.ok(new TextDecoder().decode(output).includes("Arial;"));
    assert.deepEqual(runs(output).filter(([text]) => text !== "\t"), [["A", family], ["B", "Helvetica"]]);
  });
}
it("declares a family first encountered in a later table cell after body text", async () => {
  const output = await convert(`<w:p>${run("A", "Arial")}</w:p><w:tbl><w:tr><w:tc><w:p>${run("B", "Arial")}</w:p></w:tc><w:tc><w:p>${run("C", "Courier New")}</w:p></w:tc></w:tr><w:tr><w:tc><w:p>${run("D", "Times New Roman")}</w:p></w:tc></w:tr></w:tbl>`);
  assert.deepEqual(runs(output).filter(([text]) => text !== "\t"), [["A", "Helvetica"], ["B", "Helvetica"], ["C", "Courier"], ["D", "Times New Roman"]]);
});
