import assert from "node:assert/strict";
import {it} from "node:test";
import {parseXml} from "@poe-code/safe-fs/xml";
import {DocxRunFonts} from "./docx-run-font.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "./index.js";
import families from "./fixtures/docx-kerned-family.json" with {type: "json"};
import authoredNames from "./fixtures/docx-authored-font-name.json" with {type: "json"};

const recorded = [...families.filter(row => row.family === "Arial"), ...authoredNames].map(row => ({...row, named: false}))
  .concat(authoredNames.map(row => ({...row, id: "named-" + row.id, named: true})));

const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const face = (name: string) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}"/>`;
const namedStyle = (name: string) => `<w:style w:type="character" w:styleId="Alias" w:customStyle="1"><w:name w:val="Alias"/><w:rPr>${face(name)}</w:rPr></w:style>`;
function document(sample: typeof recorded[number], split = false) {
  const runs = [{text: sample.text, properties: face("Arial")}, {text: sample.tail, properties: sample.named ? '<w:rStyle w:val="Alias"/>' : face(sample.family)}];
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="2"/></w:rPr></w:rPrDefault></w:docDefaults>${sample.named ? namedStyle(sample.family) : ""}</w:styles>`),
    "word/document.xml": encode(`<w:document ${namespace}><w:body><w:p><w:pPr><w:ind w:left="360"/></w:pPr>${(split ? runs.flatMap(run => [...run.text].map(text => ({...run, text}))) : runs).map(run => `<w:r><w:rPr>${run.properties}<w:sz w:val="28"/><w:kern w:val="${sample.kern}"/></w:rPr><w:t xml:space="preserve">${run.text}</w:t></w:r>`).join("")}</w:p><w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)
  });
}
function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual([...files.keys()], ["/input.docx", "/output/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [288, 792]);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded actual Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Named alias rows
// have w:name/customStyle; same-name named-style hints are a separate gap.
for (const sample of recorded) it(`retains selected font-name portions ${sample.id} (sync)`, () => {
  const page = convert(document(sample));
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.text + sample.tail);
  assert.equal(page.paths.length, 0);
  for (const [index, glyph] of page.glyphs.entries()) {
    assert.ok(glyph.fontName.endsWith("LiberationSans"));
    assert.equal(glyph.fontSize, 14);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index} ${glyph.unicode}: ${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(glyph.baselineY - sample.baseline) < 0.0001);
  }
});

for (const family of ["Arial", "arial"]) it(`keeps equivalent ${family} XML splits continuous (sync)`, () => {
  const sample = recorded.find(row => !row.named && row.kern === 2 && row.family === family && row.text.startsWith(" "))!;
  assert.deepEqual(convert(document(sample, true)), convert(document(sample)));
});

const defaults = (properties: string) => `<w:docDefaults><w:rPrDefault><w:rPr>${properties}</w:rPr></w:rPrDefault></w:docDefaults>`;
const style = (id: string, type: string, properties: string, parent = "", isDefault = false) => `<w:style w:type="${type}" w:styleId="${id}"${isDefault ? ' w:default="1"' : ""}><w:name w:val="${id}"/>${parent ? `<w:basedOn w:val="${parent}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
const theme = '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme name="Selected"><a:majorFont><a:latin typeface="ARIAL"/></a:majorFont><a:minorFont><a:latin typeface="arial"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>';
const themed = '<w:rFonts w:ascii="Arial" w:asciiTheme="minorHAnsi"/>';
for (const [name, definitions, paragraphProperties, runProperties, selected, pdfSelected = selected] of [
  ["document defaults", defaults(face("arial")), "", "", "arial"],
  ["default paragraph over defaults", defaults(face("Arial")) + style("Normal", "paragraph", face("arial"), "", true), "", "", "arial"],
  ["inherited paragraph", defaults(face("Arial")) + style("Base", "paragraph", face("ARIAL")) + style("Derived", "paragraph", "", "Base"), '<w:pStyle w:val="Derived"/>', "", "ARIAL"],
  ["character default metadata", style("Normal", "paragraph", face("Arial"), "", true) + style("DefaultCharacter", "character", face("arial"), "", true), "", "", "arial", "Arial"],
  ["inherited named character", style("Base", "character", face("arial")) + style("Derived", "character", "", "Base"), "", '<w:rStyle w:val="Derived"/>', "arial"],
  ["direct over named character", namedStyle("Arial"), "", '<w:rStyle w:val="Alias"/>' + face("ARIAL"), "ARIAL"],
  ["default theme", defaults(themed), "", "", "arial"],
  ["inherited paragraph theme", style("Base", "paragraph", themed) + style("Derived", "paragraph", "", "Base"), '<w:pStyle w:val="Derived"/>', "", "arial"],
  ["named character theme", style("Theme", "character", themed), "", '<w:rStyle w:val="Theme"/>', "arial"],
  ["direct theme over literal", defaults(face("Arial")), "", themed, "arial"],
  ["inherited hAnsi without ASCII", defaults('<w:rFonts w:hAnsi="ARIAL"/>'), "", "", "ARIAL"]
]) for (const kern of [0, 2]) it(`selects ${name} for completed portions (kern=${kern})`, () => {
  const sample = recorded.find(row => !row.named && row.kern === kern && row.family === pdfSelected && row.text === "AVTo ")!;
  const styles = `<w:styles ${namespace}>${definitions}</w:styles>`;
  const paragraph = `<w:p ${namespace}><w:pPr><w:ind w:left="360"/>${paragraphProperties}</w:pPr><w:r><w:rPr>${face("Arial")}<w:sz w:val="28"/><w:kern w:val="${kern}"/></w:rPr><w:t xml:space="preserve">AVTo </w:t></w:r><w:r><w:rPr>${runProperties}<w:sz w:val="28"/><w:kern w:val="${kern}"/></w:rPr><w:t>World</w:t></w:r></w:p>`;
  const parsed = parseXml(paragraph);
  assert.deepEqual(new DocxRunFonts(parseXml(styles), parseXml(theme)).resolve(parsed, parsed.children.at(-1)!), {fontFamily: "Arial", sourceFontFamily: selected});
  // A character default remains metadata in PDF until selected with rStyle.
  assert.deepEqual(new DocxRunFonts(parseXml(styles), parseXml(theme), true).resolve(parsed, parsed.children.at(-1)!), {fontFamily: "Arial", sourceFontFamily: pdfSelected});
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "word/styles.xml": encode(styles), "word/theme/theme1.xml": encode(theme),
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${paragraph}<w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)
  });
  // Selection substitutions preserve the recorded direct alias's complete paint.
  assert.deepEqual(convert(input), convert(document(sample)));
});

it("preserves implicit, exact-name, ignored-slot and inherited selections", () => {
  const run = parseXml(`<w:r ${namespace}><w:t>ASCII</w:t></w:r>`), paragraph = parseXml(`<w:p ${namespace}/>`);
  assert.deepEqual(new DocxRunFonts().resolve(paragraph, run), {fontFamily: "Carlito", sourceFontFamily: "Calibri"});
  assert.deepEqual(new DocxRunFonts(parseXml(`<w:styles ${namespace}>${defaults("")}</w:styles>`)).resolve(paragraph, run), {fontFamily: "Times New Roman", sourceFontFamily: "Times New Roman"});
  const styles = parseXml(`<w:styles ${namespace}>${defaults(face("arial"))}${namedStyle("ARIAL")}</w:styles>`);
  for (const properties of [face("Arial"), '<w:rStyle w:val="Alias"/>' + face("Arial"), '<w:rFonts w:ascii="Arial" w:hAnsiTheme="unused"/>']) {
    const direct = parseXml(`<w:r ${namespace}><w:rPr>${properties}</w:rPr><w:t>ASCII</w:t></w:r>`);
    assert.deepEqual(new DocxRunFonts(styles).resolve(paragraph, direct), {fontFamily: "Arial", sourceFontFamily: "Arial"});
  }
});

it("keeps synchronous output atomic on an invalid selected name", () => {
  const sample = recorded[0]!, input = document({...sample, family: "Unsupported selected font"});
  const original = input.slice(), previous = new TextEncoder().encode("saved PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX run font family"));
  assert.deepEqual([...files], [["/input.docx", original], ["/input.pdf", previous]]);
});
