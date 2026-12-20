import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const text = "BeforeAfter AVATAR MiWi 0123";
const layout = (name: string, margins: string, width = 612, height = 792) => `<style:page-layout style:name="${name}"><style:page-layout-properties fo:page-width="${width}pt" fo:page-height="${height}pt" ${margins}/></style:page-layout>`;
const master = (name: string, layout: string) => `<style:master-page style:name="${name}" style:page-layout-name="${layout}"/>`;
function document(properties: string, {selection = "initial", body = text, width = 612, height = 792, font = 'fo:font-family="Arial" fo:font-size="12pt"'} = {}) {
  const selectionAttribute = selection === "named" ? 'style:master-page-name="Selected"' : selection === "inherited" ? 'style:parent-style-name="Parent"' : "";
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph" ${selectionAttribute}><style:text-properties ${font} style:letter-kerning="false"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/></office:styles><office:automatic-styles>${layout("Unused", 'fo:margin="9pt"')}${layout("PM", properties, width, height)}</office:automatic-styles><office:master-styles>${selection === "initial" ? "" : master("Unselected", "Unused")}${master("Selected", "PM")}</office:master-styles></office:document-styles>`)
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

// Actual Matbee 2.7.2 WASM (LibreOfficeDev 24.8.8.0.0) recorded Arial 12pt:
// left 72 -> 144 moves X 72.1 -> 144.1; top 72 -> 108 moves Y 83.25 -> 119.25.
// Compare the authored deltas; the independent 0.1pt PDF paint origin is not fitted here.
for (const selection of ["initial", "named", "inherited"])
it(`sync ODT applies recorded margin deltas from the ${selection} master`, () => {
  const origins = [[72, 72], [144, 72], [72, 108], [144, 108]].map(([left, top]) => {
    const pdf = convert(document(`fo:margin-left="${left}pt" fo:margin-top="${top}pt" fo:margin-right="72pt" fo:margin-bottom="72pt"`, {selection}));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(glyphs.map(g => g.unicode).join(""), text);
    assert.ok(glyphs.every(g => g.fontName.includes("LiberationSans") && g.fontSize === 12));
    const first = glyphs[0]!;
    assert.ok(Math.abs(first.matrix[4] - 0.1 - left!) < 0.001);
    assert.ok(Math.abs(page.height - first.matrix[5] - top! - 11.25) < 0.001);
    return [first.matrix[4], page.height - first.matrix[5]];
  });
  assert.deepEqual(origins.map(([x, y]) => [x! - origins[0]![0]!, y! - origins[0]![1]!]), [[0, 0], [72, 0], [0, 36], [72, 36]]);
});

it("sync ODT resolves zero, shorthand and side overrides in physical units", () => {
  for (const properties of ['fo:margin="1in" fo:margin-left="5.08cm" fo:margin-top="38.1mm"', 'fo:margin="0pt" fo:margin-left="12pc" fo:margin-top="144px"']) {
    const page = convert(document(properties)).getPage(0), glyph = page.evaluateDisplayList().glyphs[0]!;
    assert.ok(Math.abs(glyph.matrix[4] - 144.1) < 0.001);
    assert.ok(Math.abs(page.height - glyph.matrix[5] - 119.25) < 0.001);
  }
  const glyph = convert(document('fo:margin="0pt"')).getPage(0).evaluateDisplayList().glyphs[0]!;
  assert.equal(glyph.matrix[4], 0.1);
  assert.equal(792 - glyph.matrix[5], 11.25);
});

it("sync ODT anchors different real font ascents to the same authored body top", () => {
  for (const [family, size, ascent] of [["Arial", 12, 11.25], ["Arial", 24, 22.55], ["Times New Roman", 12, 11.2]] as const) {
    const page = convert(document('fo:margin="72pt"', {font: `fo:font-family="${family}" fo:font-size="${size}pt"`})).getPage(0);
    const glyph = page.evaluateDisplayList().glyphs[0]!;
    assert.ok(Math.abs(page.height - glyph.matrix[5] - 72 - ascent) < 0.001, `${family} ${size}: ${page.height - glyph.matrix[5]}`);
  }
});

it("sync ODT uses all four margins for wrapping and page capacity without losing text", () => {
  const body = "M".repeat(380);
  const results = [[24, 24, 24, 24], [72, 24, 24, 24], [24, 72, 24, 24], [24, 24, 72, 24], [24, 24, 24, 72]].map(([left, right, top, bottom]) => {
    const pdf = convert(document(`fo:margin-left="${left}pt" fo:margin-right="${right}pt" fo:margin-top="${top}pt" fo:margin-bottom="${bottom}pt"`, {body, width: 360, height: 240}));
    let extracted = "";
    for (let i = 0; i < pdf.pageCount; i++) {
      const page = pdf.getPage(i), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(page.width, 360);
      assert.ok(Math.abs(page.height - 240.0094488188976) < 0.000001);
      assert.ok(glyphs.length);
      assert.ok(glyphs.every(g => g.matrix[4] - 0.1 >= left! && g.matrix[4] - 0.1 + g.advanceWidth <= 360 - right! + 0.01 && g.matrix[5] > bottom! && g.matrix[5] <= page.height - top!));
      assert.ok(Math.abs(page.height - glyphs[0]!.matrix[5] - top! - 11.25) < 0.001);
      extracted += glyphs.map(g => g.unicode).join("");
    }
    assert.equal(extracted, body);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    return {pages: pdf.pageCount, lines: new Set(glyphs.map(g => g.matrix[5])).size, firstLine: glyphs.filter(g => g.matrix[5] === glyphs[0]!.matrix[5]).length};
  });
  for (const i of [1, 2]) assert.ok(results[i]!.firstLine < results[0]!.firstLine);
  for (const i of [3, 4]) assert.ok(results[i]!.lines < results[0]!.lines);
  for (const result of results.slice(1)) assert.ok(result.pages > results[0]!.pages);
});

it("sync ODT rejects invalid margins and exhausted body areas atomically", () => {
  for (const properties of ['fo:margin-left="-1pt"', 'fo:margin-top="NaNpt"', 'fo:margin="1e309pt"', 'fo:margin-bottom="14401pt"', `fo:margin-left="${"9".repeat(65)}pt"`, 'fo:margin-left="600pt" fo:margin-right="12pt"', 'fo:margin-top="780pt" fo:margin-bottom="12pt"']) {
    const input = document(properties), original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 1, properties);
    assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
  }
});

it("sync ODT leaves absent margins unchanged and keeps bold emphasis geometry under translation", () => {
  const page = convert(document("")).getPage(0), first = page.evaluateDisplayList().glyphs[0]!;
  assert.equal(first.matrix[4], 54.1);
  assert.ok(Math.abs(page.height - first.matrix[5] - 72.95) < 0.001);
  const font = 'fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="bold" style:text-emphasize="dot above"';
  const displays = [72, 108].map(top => convert(document(`fo:margin="72pt" fo:margin-top="${top}pt"`, {font})).getPage(0).evaluateDisplayList());
  assert.equal(displays[0]!.paths.length, [...text].filter(c => c !== " ").length);
  assert.equal(displays[1]!.paths.length, displays[0]!.paths.length);
  for (const [i, glyph] of displays[0]!.glyphs.entries()) {
    const moved = displays[1]!.glyphs[i]!;
    assert.ok(glyph.fontName.includes("LiberationSans-Bold"));
    assert.equal(moved.fontName, glyph.fontName);
    assert.equal(moved.matrix[4], glyph.matrix[4]);
    assert.equal(moved.advanceWidth, glyph.advanceWidth);
    assert.ok(Math.abs(glyph.matrix[5] - moved.matrix[5] - 36) < 0.001);
  }
  for (const [i, path] of displays[0]!.paths.entries()) {
    const moved = displays[1]!.paths[i]!;
    assert.deepEqual(moved.fillColor, path.fillColor);
    assert.equal(moved.segments.length, path.segments.length);
    for (const [j, segment] of path.segments.entries()) {
      const actual = moved.segments[j]!;
      assert.equal(actual.kind, segment.kind);
      for (const [key, value] of Object.entries(segment)) if (typeof value === "number")
        assert.ok(Math.abs((actual as unknown as Record<string, number>)[key]! - value + (key.startsWith("y") ? 36 : 0)) < 0.001);
    }
  }
});
