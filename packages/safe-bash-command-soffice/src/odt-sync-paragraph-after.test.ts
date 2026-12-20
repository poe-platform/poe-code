import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(properties: string, {count = 3, height = 792, parent = "", font = "", defaults = ""} = {}) {
  return {
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph" style:parent-style-name="Parent">${properties ? `<style:paragraph-properties ${properties}/>` : ""}</style:style><style:style style:name="T" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style></office:automatic-styles><office:body><office:text>${Array.from({length: count}, (_, i) => `<text:p text:style-name="P"><text:span text:style-name="T">Line ${String(i + 1).padStart(2, "0")}.</text:span></text:p>`).join("")}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${defaults}<style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected">${parent}<style:text-properties ${font}/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="Unused"><style:page-layout-properties fo:page-width="300pt" fo:page-height="300pt" fo:margin="9pt"/></style:page-layout><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="${height}pt" fo:margin="72pt" fo:margin-bottom="${height === 792 ? 72 : 54}pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="First" style:page-layout-name="Unused"/><style:master-page style:name="Selected" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
  };
}
function convert(parts: ReturnType<typeof document>) {
  const input = createStoredZipArchive(parts), original = input.slice();
  const files = new Map([["/input.odt", input], ["/output/input.pdf", encode("previous PDF")]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  assert.deepEqual(files.get("/input.odt"), original);
  return PdfDocument.load(files.get("/output/input.pdf")!);
}

// Actual Matbee 2.7.2 WASM / LibreOfficeDev 24.8.8.0.0, three Arial 12pt
// paragraphs: a 13.8pt line advance plus exactly the authored after gap.
// The 5pt control already passed. These checks do not fit glyph paint origins.
const defaultSeven = '<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-bottom="7pt"/></style:default-style>';
for (const [name, properties, defaults, recorded, parent] of [
  ["absent", "", "", [83.25, 97.05, 110.85]],
  ["document default zero", "", '<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-bottom="0pt"/></style:default-style>', [83.25, 97.05, 110.85]],
  ["document default seven", "", defaultSeven, [83.25, 104.05, 124.85]],
  ["automatic top only with default seven", 'fo:margin-top="0pt"', defaultSeven, [83.25, 104.05, 124.85]],
  ["named top only with default seven", 'fo:text-align="left"', defaultSeven, [83.25, 104.05, 124.85], '<style:paragraph-properties fo:margin-top="0pt"/>'],
  ["top only with default zero", 'fo:margin-top="0pt"', '<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-bottom="0pt"/></style:default-style>', [83.25, 97.05, 110.85]],
  ["direct zero over default seven", 'fo:margin-top="0pt" fo:margin-bottom="0pt"', defaultSeven, [83.25, 97.05, 110.85]],
  ["direct five over default seven", 'fo:margin-top="0pt" fo:margin-bottom="5pt"', defaultSeven, [83.25, 102.05, 120.85]],
  ["direct zero", 'fo:margin-top="0pt" fo:margin-bottom="0pt"', "", [83.25, 97.05, 110.85]],
  ["direct five", 'fo:margin-bottom="5pt"', "", [83.25, 102.05, 120.85]],
  ["direct twelve", 'fo:margin-top="0pt" fo:margin-bottom="12pt"', "", [83.25, 109.05, 134.85]]
] as const)
it(`sync ODT preserves recorded ${name} paragraph after spacing`, () => {
  const pdf = convert(document(properties, {defaults, parent}));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Line 01.Line 02.Line 03.");
  assert.ok(glyphs.every(g => g.fontName.split("+").at(-1) === "LiberationSans" && g.fontSize === 12));
  const baselines = [...new Set(glyphs.map(g => page.height - g.matrix[5]))];
  assert.equal(baselines.length, 3);
  for (const [i, expected] of recorded.entries()) assert.ok(Math.abs(baselines[i]! - expected) < 0.0001, `${baselines}`);
});

// Reduced actual WASM controls: no child paragraph properties inherits 12pt;
// child top=0 creates its own vertical margins with bottom=0.
for (const [properties, gap] of [["", 12], ['fo:margin-top="0pt"', 0], ['fo:margin-bottom="0pt"', 0]] as const)
it(`sync ODT resolves recorded parent bottom12 with child ${properties || "absent properties"}`, () => {
  const pdf = convert(document(properties, {parent: '<style:paragraph-properties fo:margin-bottom="12pt"/>'}));
  const page = pdf.getPage(0), baselines = [...new Set(page.evaluateDisplayList().glyphs.map(g => page.height - g.matrix[5]))];
  assert.equal(baselines.length, 3);
  for (let i = 1; i < 3; i++) assert.ok(Math.abs(baselines[i]! - baselines[i - 1]! - 13.8 - gap) < 0.0001);
});

// A local vertical-margin pair uses document defaults for its missing half,
// even when a named ancestor supplies a different bottom margin.
for (const bottom of [undefined, 7]) it(`sync ODT keeps paired named inheritance with default bottom ${bottom ?? "absent"}`, () => {
  const resources = new Map([["styles.xml", encode(`<office:document-styles ${ns}><office:styles>${bottom === undefined ? "" : defaultSeven}
    <style:style style:name="Base" style:family="paragraph"><style:paragraph-properties fo:margin-bottom="12pt"/></style:style>
    <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties fo:margin-top="0pt"/></style:style>
    <style:style style:name="Grand" style:family="paragraph" style:parent-style-name="Child"/>
    </office:styles></office:document-styles>`)]]);
  const content = encode(`<office:document-content ${ns}><office:automatic-styles>
    <style:style style:name="Automatic" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties fo:margin-top="0pt"/></style:style>
    <style:style style:name="Alignment" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties fo:text-align="left"/></style:style>
    </office:automatic-styles><office:body><office:text>${["Base", "Child", "Grand", "Automatic", "Alignment"].map(name => `<text:p text:style-name="${name}">${name}</text:p>`).join("")}</office:text></office:body></office:document-content>`);
  assert.deepEqual(odtPdfBlocks(content, resources).map(block => block.spaceAfter), [12, bottom ?? 0, bottom ?? 0, bottom ?? 0, 12]);
});

it("sync ODT small-page capacity changes only with the actual paragraph after gap", () => {
  const results = [undefined, 0, 5, 12].map(gap => {
    const pdf = convert(document(gap === undefined ? "" : `fo:margin-top="0pt" fo:margin-bottom="${gap}pt"`, {count: 22, height: 240}));
    let text = "";
    const counts: number[] = [];
    for (let i = 0; i < pdf.pageCount; i++) {
      const page = pdf.getPage(i), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(page.width, 612);
      assert.ok(Math.abs(page.height - 240.0094488188976) < 0.000001);
      assert.ok(glyphs.every(g => g.fontName.split("+").at(-1) === "LiberationSans" && g.fontSize === 12));
      const baselines = [...new Set(glyphs.map(g => page.height - g.matrix[5]))];
      assert.ok(Math.abs(baselines[0]! - 83.25) < 0.0001);
      for (let j = 1; j < baselines.length; j++) assert.ok(Math.abs(baselines[j]! - baselines[j - 1]! - 13.8 - (gap ?? 0)) < 0.0001);
      assert.ok(baselines.at(-1)! < 240 - 54);
      text += glyphs.map(g => g.unicode).join("");
      counts.push(baselines.length);
    }
    assert.equal(text, Array.from({length: 22}, (_, i) => `Line ${String(i + 1).padStart(2, "0")}.`).join(""));
    return counts;
  });
  assert.deepEqual(results, [[8, 8, 6], [8, 8, 6], [6, 6, 6, 4], [4, 4, 4, 4, 4, 2]]);
});

it("sync ODT after spacing preserves inherited italic/color, fonts, horizontal origins and line height", () => {
  const displays = [0, 12].map(gap => convert(document(`fo:margin-bottom="${gap}pt"`, {font: 'fo:font-style="italic" fo:color="#0000ff"'})).getPage(0).evaluateDisplayList().glyphs);
  assert.equal(displays[0]!.length, displays[1]!.length);
  for (const [i, glyph] of displays[0]!.entries()) {
    const moved = displays[1]![i]!;
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans-Italic");
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 1});
    for (const key of ["unicode", "fontName", "fontSize", "advanceWidth", "color"] as const) assert.deepEqual(moved[key], glyph[key]);
    assert.deepEqual(moved.matrix.slice(0, 5), glyph.matrix.slice(0, 5));
    assert.ok(Math.abs(glyph.matrix[5] - moved.matrix[5] - Math.floor(i / 8) * 12) < 0.0001);
  }
});

it("sync ODT reuses physical length parsing, defaults Word spacing to zero and leaves presentations unchanged", () => {
  for (const value of ["12pt", "1pc", "16px", "0.16666666666666666in"]) {
    const parts = document(`fo:margin-bottom="${value}"`);
    const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
    assert.ok(blocks.every(block => block.spaceAfter === 12 && block.spaceBefore === 0 && block.lineSpacing === undefined));
  }
  const parts = document("");
  assert.ok(odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts))).every(block => block.spaceAfter === 0));
  const presentation = encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-bottom="12pt"/></style:style></office:automatic-styles><office:body><office:presentation><text:p text:style-name="P">Line</text:p></office:presentation></office:body></office:document-content>`);
  assert.equal(odtPdfBlocks(presentation, new Map())[0]!.spaceAfter, undefined);
});

it("sync ODT rejects invalid paragraph after lengths without replacing source or existing output", () => {
  for (const value of ["NaNpt", "1e309pt", "-1pt", "14401pt", "9".repeat(65) + "pt"]) for (const defaults of [false, true]) {
    const parts = defaults ? document('fo:margin-top="0pt"', {defaults: `<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-bottom="${value}"/></style:default-style>`}) : document(`fo:margin-bottom="${value}"`);
    const input = createStoredZipArchive(parts), original = input.slice(), previous = encode("previous PDF");
    const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 1, value);
    assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
  }
});
