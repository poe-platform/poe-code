import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseHtmlBlocks} from "./html.js";
import {runSofficeCliSync} from "./index.js";
import cases from "./html-margin-priority-cases.json" with {type: "json"};

function inputHtml(css: string) {
  const common = "font-family:Liberation Serif;font-size:12pt;line-height:12pt;";
  return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<p style="${common}margin-bottom:1pt">A</p><p style="${common}${css}">B</p>` +
    `<p style="${common}margin-bottom:1pt">C</p></body></html>`;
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
// Removing only !important yields identical reference pixels at 72/144 DPI.
// Compare direct HTML vertical origins; the horizontal-origin residual is separate.
for (const reference of cases) test(`HTML margin declaration order matches recorded Writer: ${reference.name}`, () => {
  const html = inputHtml(reference.css);
  assert.equal(createHash("sha256").update(html).digest("hex"), reference.inputSHA256);
  const page = convert(html), display = page.evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "ABC");
  assert.deepEqual(display.glyphs.map(glyph => Math.round((page.height - glyph.baselineY) * 100) / 100), reference.baselines);
  assert.deepEqual(display, convert(inputHtml(reference.css.replaceAll("!important", ""))).evaluateDisplayList());
});

test("inline margin order preserves valid resets, ignored components and run formatting", () => {
  for (const tag of ["p", "h2"]) {
    for (const css of [
      "margin:2pt!important;margin:8pt",
      "margin:8pt!important;margin:0pt",
      "margin:2pt!important;margin-top:8pt;margin-right:6pt;margin-bottom:4pt;margin-left:3pt",
      "margin:2pt!important;margin:0;margin-left:invalid;margin-right:-1pt",
      "margin:2pt!important;margin:0 12pt 0 16pt",
    ]) {
      const html = `<${tag} style="${css};text-indent:-1pt"><b>A</b><i>B</i><br>C</${tag}>`;
      assert.deepEqual(parseHtmlBlocks(html), parseHtmlBlocks(html.replaceAll("!important", "")), `${tag}: ${css}`);
    }
  }
});
