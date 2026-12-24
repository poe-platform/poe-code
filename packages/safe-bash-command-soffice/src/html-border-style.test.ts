import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseHtmlBlocks} from "./html.js";
import {runSofficeCliSync} from "./index.js";
import samples from "./fixtures/html-border-style.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with Liberation Mono.
// Original/longhand and ODT reread rasters matched at 72/144 DPI;
// ODT paragraph properties independently confirmed every edge's components.
// Box widths include Writer's whole-twip rounding of double-border bands.
for (const sample of samples) test(`HTML border-style matches Writer: ${sample.name}`, () => {
  const block = parseHtmlBlocks(sample.html)[1]!;
  const {space: ignoredSpace, ...bottom} = block.bottomBorder ?? {};
  assert.deepEqual([block.paragraphBox?.borders.top, block.paragraphBox?.borders.right,
    block.bottomBorder && bottom, block.paragraphBox?.borders.left].map(border => border ?? null), sample.borders);
  const displays = [sample.html, sample.canonical].map(html => {
    const input = new TextEncoder().encode(html), original = input.slice(), files = new Map([["/input.html", input]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    assert.deepEqual([...files.keys()], ["/input.html", "/output/input.pdf"]);
    const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  });
  assert.deepEqual(displays[0], displays[1]);
  const {glyphs, paths, images} = displays[0]!;
  assert.deepEqual(images, []);
  assert.equal(paths.length, sample.borders.reduce((count, border) => count + (border?.style === "double" ? 2 : border ? 1 : 0), 0));
  for (const border of sample.borders) {
    if (!border) continue;
    const color = [0, 2, 4].map(offset => parseInt(border.color.slice(offset, offset + 2), 16));
    const strokes = paths.filter(path => path.strokeColor && [path.strokeColor.r, path.strokeColor.g, path.strokeColor.b]
      .every((channel, index) => Math.round(channel * 255) === color[index]));
    assert.equal(strokes.length, border.style === "double" ? 2 : 1);
    for (const path of strokes) {
      assert.ok(Math.abs(path.strokeWidth! - border.width / (border.style === "double" ? 3 : 1)) < 0.0001);
      assert.deepEqual(path.dashArray ?? [], border.style === "dotted" ? [0.5, 1] : border.style === "dashed" ? [8, 2.5] : []);
      assert.equal(path.dashPhase ?? 0, 0);
    }
  }
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.lines.map(line => line.text).join(""));
  let offset = 0;
  for (const line of sample.lines) {
    for (const [column, glyph] of glyphs.slice(offset, offset + line.text.length).entries()) {
      assert.deepEqual([glyph.fontName, glyph.fontSize, glyph.color], ["LiberationMono", 12, {r: 0, g: 0, b: 0}]);
      assert.ok(Math.abs(glyph.matrix[4] - line.x - column * 7.2) < 0.001);
      assert.ok(Math.abs(792 - glyph.baselineY - line.y) < 0.001);
    }
    offset += line.text.length;
  }
});

test("HTML border-style retains hidden components, padding and declaration order", () => {
  const [block] = parseHtmlBlocks('<p style="padding:6pt;border:2pt solid blue;border-style:none;border-width:3pt;border-color:#c00;BORDER-STYLE: /* style */ DOUBLE !important;border-style:solid;border-left:none">Text</p>');
  assert.deepEqual(block!.bottomBorder, {width: 3, color: "cc0000", space: 6});
  assert.deepEqual(block!.paragraphBox, {borders: {top: {width: 3, color: "cc0000"}, right: {width: 3, color: "cc0000"}}, padding: {top: 6, right: 6}});
});

test("HTML border-style stays within its paragraph", () => {
  const blocks = parseHtmlBlocks('<p style="border:2pt solid blue">A<span style="border-style:none">B</span></p><p>C</p><h1 style="border:2pt solid blue;border-style:dotted">Heading</h1><p><span style="border-style:solid">D</span></p>');
  assert.deepEqual(blocks[0]!.bottomBorder, {width: 2, color: "0000ff", space: 1.4});
  for (const block of blocks.slice(1)) {
    assert.equal(block.paragraphBox, undefined);
    assert.equal(block.bottomBorder, undefined);
  }
});
