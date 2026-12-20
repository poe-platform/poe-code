import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const text = "BeforeAfter AVATAR MiWi 0123";
const paragraph = `<text:p text:style-name="P">${text}</text:p>`;
const layout = (name: string, properties: string) => `<style:page-layout style:name="${name}"><style:page-layout-properties ${properties}/></style:page-layout>`;
const master = (name: string, layout: string) => `<style:master-page style:name="${name}" style:page-layout-name="${layout}"/>`;
const style = (name: string, attributes = "") => `<style:style style:name="${name}" style:family="paragraph" ${attributes}><style:text-properties fo:font-family="Arial" fo:font-size="12pt" style:letter-kerning="false"/></style:style>`;
function document(layouts = "", masters = "", automatic = style("P"), named = "", body = paragraph) {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${named}</office:styles><office:automatic-styles>${layouts}</office:automatic-styles><office:master-styles>${masters}</office:master-styles></office:document-styles>`)
  });
}
function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  assert.deepEqual(files.get("/input.odt"), original);
  return PdfDocument.load(files.get("/output/input.pdf")!);
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0:
// Letter 612x792, small 360x504, landscape 792x612; left/top margin controls stay Letter.
// Two-master controls: default 612x792; explicit and inherited Other select 792x612.
// These assertions cover page boxes and content, independently of body margin/font painting.
for (const [name, width, height, left, top] of [
  ["Letter", 612, 792, 72, 72], ["small", 360, 504, 72, 72], ["landscape", 792, 612, 72, 72],
  ["left margin", 612, 792, 144, 72], ["top margin", 612, 792, 72, 108], ["both margins", 612, 792, 144, 108]
] as const) it(`sync ODT preserves recorded ${name} page dimensions and text`, () => {
  const pdf = convert(document(layout("PM", `fo:page-width="${width}pt" fo:page-height="${height}pt" fo:margin-left="${left}pt" fo:margin-top="${top}pt"`), master("Standard", "PM")));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  assert.deepEqual([page.width, page.height], [width, height]);
  assert.equal(page.evaluateDisplayList().glyphs.map(g => g.unicode).join(""), text);
});

const layouts = layout("Unrelated", 'fo:page-width="360pt" fo:page-height="504pt"') +
  layout("PM", 'fo:page-width="612pt" fo:page-height="792pt"') + layout("WidePM", 'fo:page-width="792pt" fo:page-height="612pt"');
const masters = master("Standard", "PM") + master("Other", "WidePM");
for (const selection of ["default", "explicit", "inherited"])
it(`sync ODT resolves recorded ${selection} master without choosing an unrelated first layout`, () => {
  const automatic = style("P", selection === "explicit" ? 'style:master-page-name="Other"' : selection === "inherited" ? 'style:parent-style-name="Parent"' : "");
  const pdf = convert(document(layouts, masters, automatic, style("Parent", 'style:master-page-name="Other"')));
  assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], selection === "default" ? [612, 792] : [792, 612]);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), text);
});

it("sync ODT keeps the selected initial master for an empty first paragraph and following unstyled content", () => {
  const pdf = convert(document(layouts, masters, style("P", 'style:master-page-name="Other"'), "", '<text:p text:style-name="P"/><text:p>Body</text:p>'));
  assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [792, 612]);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Body");
});

it("sync ODT uses existing defaults for absent mappings and never mixes unrelated dimensions", () => {
  for (const input of [document(), document(layouts), document(layouts, master("Standard", "Missing")),
    document(layouts, masters, style("P", 'style:master-page-name="Missing"'))]) {
    const page = convert(input).getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
  }
  const page = convert(document(layouts + layout("Partial", 'fo:page-width="360pt"'), master("Standard", "Partial"))).getPage(0);
  assert.deepEqual([page.width, page.height], [360, 792]);
});

it("sync ODT resolves the nearest inherited master and supported physical units", () => {
  const named = style("Parent", 'style:master-page-name="Other"');
  const automatic = style("P", 'style:parent-style-name="Parent" style:master-page-name="Standard"');
  const page = convert(document(layout("PM", 'fo:page-width="12.7cm" fo:page-height="177.8mm"'), masters, automatic, named)).getPage(0);
  assert.ok(Math.abs(page.width - 360) < 0.001);
  assert.ok(Math.abs(page.height - 504) < 0.001);
});

it("sync ODT wraps and paginates within the selected dimensions without losing text", () => {
  const body = `<text:p text:style-name="P">${"M".repeat(1200)}</text:p>`;
  const results = [360, 612].map(width => {
    const pdf = convert(document(layout("PM", `fo:page-width="${width}pt" fo:page-height="240pt"`), master("Standard", "PM"), style("P"), "", body));
    let text = "";
    for (let i = 0; i < pdf.pageCount; i++) {
      const page = pdf.getPage(i), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(page.width, width);
      assert.ok(Math.abs(page.height - 240.0094488188976) < 0.000001);
      assert.ok(glyphs.length > 0);
      assert.ok(glyphs.every(g => g.matrix[4] >= 0 && g.matrix[4] + g.advanceWidth <= width && g.matrix[5] > 0 && g.matrix[5] < 240));
      text += glyphs.map(g => g.unicode).join("");
    }
    assert.equal(text, "M".repeat(1200));
    assert.ok(pdf.pageCount > 1);
    const first = pdf.getPage(0).evaluateDisplayList().glyphs;
    return {pages: pdf.pageCount, firstLine: first.filter(g => g.matrix[5] === first[0]!.matrix[5]).length};
  });
  assert.ok(results[0]!.pages > results[1]!.pages);
  assert.ok(results[0]!.firstLine < results[1]!.firstLine);
});

it("sync ODT bounds invalid selected dimensions and cycles without replacing source or previous output", () => {
  const invalid = ["0pt", "-1pt", "NaNpt", "1e309pt", "14401pt", "9".repeat(65) + "pt"];
  const inputs = invalid.map(width => document(layout("PM", `fo:page-width="${width}" fo:page-height="504pt"`), master("Standard", "PM")));
  inputs.push(document(layouts, masters, style("P", 'style:parent-style-name="Parent"'), style("Parent", 'style:parent-style-name="P"')));
  for (const input of inputs) {
    const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("Invalid ODT"), result.stderr);
    assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
  }
  const page = convert(document(layouts + layout("InvalidUnused", 'fo:page-width="0pt"'), masters)).getPage(0);
  assert.deepEqual([page.width, page.height], [612, 792]);
});

it("sync ODT resolves a bounded long parent chain and skips empty master names", () => {
  const named = Array.from({length: 64}, (_, i) => style(`Parent${i}`, i === 63 ? 'style:master-page-name="Other"' : `style:parent-style-name="Parent${i + 1}"`)).join("");
  const page = convert(document(layouts, masters, style("P", 'style:master-page-name="" style:parent-style-name="Parent0"'), named)).getPage(0);
  assert.deepEqual([page.width, page.height], [792, 612]);
});

it("keeps presentation page geometry outside the synchronous Word change", () => {
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces} xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"><office:body><office:presentation><draw:page><text:p>Slide</text:p></draw:page></office:presentation></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:automatic-styles>${layout("PM", 'fo:page-width="360pt" fo:page-height="504pt"')}</office:automatic-styles><office:master-styles>${master("Standard", "PM")}</office:master-styles></office:document-styles>`)
  });
  const files = new Map([["/input.odp", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odp"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0);
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(page.evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Slide");
});
