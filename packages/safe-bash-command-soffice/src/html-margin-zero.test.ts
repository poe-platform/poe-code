import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseHtmlBlocks} from "./html.js";
import {runSofficeCliSync} from "./index.js";
import cases from "./html-margin-zero-cases.json" with {type: "json"};

function inputHtml(css: string) {
  const common = "font-family:Liberation Serif;font-size:12pt;line-height:12pt;margin:2pt 96pt 6pt 8pt;";
  return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<p style="${common}">A</p><p style="${common}${css}">` +
    Array.from({length: 50}, (_, index) => `B${String(index + 1).padStart(2, "0")}`).join(" ") +
    `</p><p style="${common}">C</p></body></html>`;
}

function convert(html: string) {
  const input = new TextEncoder().encode(html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0);
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned reference fonts.
// DOCX/ODT properties corroborate these margins; direct HTML supplies baselines.
// Horizontal origins remain outside reference parity; canonical inputs differ only in margins.
for (const reference of cases) test(`HTML margins retain recognized components: ${reference.name}`, () => {
  const html = inputHtml(reference.css), block = parseHtmlBlocks(html)[1]!;
  assert.equal(createHash("sha256").update(html).digest("hex"), reference.inputSHA256);
  assert.deepEqual([block.spaceBefore, block.indent?.right, block.spaceAfter, block.indent?.left], reference.margins);
  const canonical = ["top", "right", "bottom", "left"].map((side, index) => `margin-${side}:${reference.margins[index]}pt`).join(";");
  const page = convert(html), display = page.evaluateDisplayList();
  assert.deepEqual([...new Set(display.glyphs.map(glyph => Math.round((page.height - glyph.baselineY) * 100) / 100))], reference.baselines);
  assert.deepEqual(display, convert(inputHtml(canonical)).evaluateDisplayList());
});

for (const [css, baselines] of [
  ["", [39.55, 67.5, 95.45]],
  ["margin:0", [39.55, 67.5, 95.45]],
  ["margin-top:0pt;margin-bottom:0pt", [39.55, 53.35, 67.15]],
  ["margin-bottom:8pt;margin:0", [39.55, 61.35, 83.15]],
] as const) test(`HTML zero margins match recorded Writer baselines: ${css || "default"}`, () => {
  const html = ["A", "B", "C"].map(text => `<p style="font-family:Liberation Serif;font-size:12pt;line-height:12pt;${css}">${text}</p>`).join("");
  const page = convert(html), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC");
  assert.deepEqual(glyphs.map(glyph => Math.round((page.height - glyph.baselineY) * 100) / 100), baselines);
});

test("ignored unitless margins preserve paragraph runs and table-cell spacing", () => {
  const paragraph = '<p style="margin:2pt 12pt 6pt 8pt;margin:0"><b>A</b><i>B</i><br>C</p>';
  for (const html of [paragraph, `<table><tr><td>${paragraph}</td><td>Neighbor</td></tr></table>`]) {
    assert.deepEqual(parseHtmlBlocks(html), parseHtmlBlocks(html.replace(";margin:0", "")));
    assert.deepEqual(convert(html).evaluateDisplayList(), convert(html.replace(";margin:0", "")).evaluateDisplayList());
  }
});
