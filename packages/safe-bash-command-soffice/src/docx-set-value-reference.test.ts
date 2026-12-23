import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction).replaceAll("\t", "&#9;")}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
    "word/settings.xml": encode('<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="720"/></w:settings>')});
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(attr => attr.name === "text:c")?.value ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// Reduced in-memory inputs from eight two-page actual Matbee 2.7.2 WASM cases,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0.
// Recorded PDFs resolve only exact Customer; Alias retains Ada after reassignment.
// All eight ODTs retain the authored formula/string-value and save-time REF cache.
// DocumentFieldsManager.cxx:1086-1106 at d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1
// captures a nonempty string-table lookup when SET executes.
// A further 16 recorded whitespace cases (32 PDF/ODT exports) preserve the
// formula/cache in ODT. docfld.cxx:369-375 at the same revision strips only U+0020
// for LookString; DocumentFieldsManager.cxx:1088-1091 falls back to the original
// formula. NBSP, numeric-reference tabs, missing names and case mismatches stay
// literal. Literal tabs in complex instruction text match numeric references
// in simple-field attributes, including the tab spacing in direct PDF output.
for (const complex of [false, true]) for (const [value, reassign, expected] of [
  ["Customer", false, "Ada Lovelace"],
  ["customer", false, "customer"],
  ["Unassigned", false, "Unassigned"],
  ["Customer", true, "Ada Lovelace"],
  [" Customer ", false, "Ada Lovelace"],
  [" Customer", false, "Ada Lovelace"],
  ["Customer ", false, "Ada Lovelace"],
  ["\u00a0Customer\u00a0", false, "\u00a0Customer\u00a0"],
  [" Unassigned ", false, " Unassigned "],
  [" customer ", false, " customer "],
  ["\tCustomer\t", false, "Customer"]
] as const) for (const format of ["pdf", "odt"]) it(`captures recorded SET value (${complex}, ${value}, reassign=${reassign}, ${format})`, async () => {
  const paragraph = (label: number, instruction: string, cache: string) => `<w:p>${run(`Field ${label}: `)}${field(instruction, run(cache), complex)}${run(" End.")}</w:p>`;
  const input = document(paragraph(1, 'SET Customer "Ada Lovelace"', "Old assignment")
    + paragraph(2, "REF Customer", "Old customer") + paragraph(3, `SET Alias "${value}"`, "Old reassignment")
    + (reassign ? paragraph(1, 'SET Customer "Grace Hopper"', "Old assignment") : "")
    + paragraph(4, "REF Alias", "Old customer two") + (reassign ? paragraph(2, "REF Customer", "Old customer") : "")
    + `<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${run("Body page two.")}</w:p>`);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", format, "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(files.get("/source.docx"), input);
  if (format === "pdf") {
    const pdf = PdfDocument.load(files.get("/source.pdf")!);
    assert.equal(pdf.pageCount, 2);
    const pages = ["Field 1:  End.Field 2: Ada Lovelace End.Field 3:  End."
      + (reassign ? "Field 1:  End." : "") + `Field 4: ${expected} End.`
      + (reassign ? "Field 2: Grace Hopper End." : ""), "Body page two."];
    for (const [index, expectedPage] of pages.entries()) {
      const {glyphs} = pdf.getPage(index).evaluateDisplayList();
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expectedPage);
      assert.ok(glyphs.every(glyph => glyph.fontName === "LiberationSans" && glyph.fontSize === 12));
    }
    if (value === "\tCustomer\t") {
      // Recorded WASM origins: Field 4 at 90.1, Customer at 162.1, tail at 234.1.
      const line = pdf.getPage(0).evaluateDisplayList().glyphs.slice(-22);
      assert.ok(Math.abs(line[9]!.matrix[4] - line[0]!.matrix[4] - 72) < 0.02);
      assert.ok(Math.abs(line[17]!.matrix[4] - line[0]!.matrix[4] - 144) < 0.02);
      assert.ok(line.every(glyph => glyph.matrix[5] === line[0]!.matrix[5]));
    }
  } else {
    const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
    const sets = [["Customer", "Ada Lovelace"], ["Alias", value], ...(reassign ? [["Customer", "Grace Hopper"]] : [])];
    assert.deepEqual(nodes.filter(node => node.name === "text:variable-set").map(node => ({attributes: Object.fromEntries(node.attributes.map(attr => [attr.name, attr.value])), cache: text(node)})),
      sets.map(([name, value]) => ({attributes: {"text:name": name, "text:display": "none", "text:formula": `ooow:${value}`, "office:value-type": "string", "office:string-value": value}, cache: ""})));
    assert.deepEqual(nodes.filter(node => node.name === "text:variable-get").map(node => ({attributes: Object.fromEntries(node.attributes.map(attr => [attr.name, attr.value])), cache: text(node)})),
      [["Customer", "Old customer"], ["Alias", "Old customer two"], ...(reassign ? [["Customer", "Old customer"]] : [])].map(([name, cache]) => ({attributes: {"text:name": name}, cache})));
  }
});

for (const [label, instructions, value] of [
  ["numeric tabs", ['SET Alias &quot;&#9;Customer&#x9;&quot;'], "\tCustomer\t"],
  ["split literal tabs", ['SET Ali', 'as &quot;', '\t', 'Cus', 'tomer', '\t', '&quot;'], "\tCustomer\t"],
  ["split numeric tabs", ['SET Ali', 'as &quot;&#9;', 'Cus', 'tomer', '&#x9;&quot;'], "\tCustomer\t"],
  ["split instruction at length limit", ['SET Alias &quot;\tCustomer\t&quot;', " ".repeat(234)], "\tCustomer\t"],
  ["split instruction beyond length limit", ['SET Alias &quot;\tCustomer\t&quot;', " ".repeat(235)], undefined]
] as const) it(`decodes bounded complex SET content (${label})`, async () => {
  const input = document('<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
    + instructions.map(part => `<w:r><w:instrText xml:space="preserve">${part}</w:instrText></w:r>`).join("")
    + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run("Old alias")
    + '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>');
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  assert.deepEqual(nodes.filter(node => node.name === "text:variable-set").map(node => ({attributes: Object.fromEntries(node.attributes.map(attr => [attr.name, attr.value])), cache: text(node)})),
    value === undefined ? [] : [{attributes: {"text:name": "Alias", "text:display": "none", "text:formula": `ooow:${value}`, "office:value-type": "string", "office:string-value": value}, cache: ""}]);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text), [value === undefined ? "Old alias" : ""]);
});

it("keeps literal XML attribute whitespace normalized while preserving numeric references", async () => {
  const input = document('<w:p><w:fldSimple w:instr="SET Literal &quot;A\tB\nC\r\nD&quot;"/>'
    + '<w:fldSimple w:instr="SET Reference &quot;A&#9;B&#10;C&#13;D&quot;"/></w:p>');
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml"))))];
  assert.deepEqual(nodes.filter(node => node.name === "text:variable-set").map(node => Object.fromEntries(node.attributes.map(attr => [attr.name, attr.value]))),
    [["Literal", "A B C D"], ["Reference", "A\tB\nC\rD"]].map(([name, value]) => ({"text:name": name, "text:display": "none", "text:formula": `ooow:${value}`, "office:value-type": "string", "office:string-value": value})));
});

for (const complex of [false, true]) it(`keeps captured SET values and REF styles through repeated table layout (${complex})`, async () => {
  const input = document('<w:p>' + field('SET Customer "Ada Lovelace"', "", complex)
    + field('SET Alias " Customer "', "", complex) + '</w:p>'
    + '<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="8000"/></w:tblGrid><w:tr><w:tc><w:p>'
    + field("REF Alias", run("Old alias", '<w:i/><w:color w:val="0000FF"/>'), complex)
    + field('SET Customer "Grace Hopper"', "", complex) + '</w:p></w:tc></w:tr></w:tbl><w:p>'
    + field("REF Alias", run("Old alias again", '<w:b/><w:color w:val="FF0000"/>'), complex) + '</w:p>');
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const {glyphs} = PdfDocument.load(files.get("/source.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Ada LovelaceAda Lovelace");
  for (const glyph of glyphs.slice(0, "Ada Lovelace".length)) {assert.ok(glyph.fontName.includes("Italic")); assert.deepEqual(glyph.color, {r: 0, g: 0, b: 1});}
  for (const glyph of glyphs.slice("Ada Lovelace".length)) {assert.ok(glyph.fontName.includes("Bold")); assert.deepEqual(glyph.color, {r: 1, g: 0, b: 0});}
});
