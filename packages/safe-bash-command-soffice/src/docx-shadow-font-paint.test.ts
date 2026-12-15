import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { dictGet, PdfDocument } from "@poe-code/pdf-ast";
import { runSofficeCli, runSofficeCliSync } from "./index.js";

// Recorded LibreOffice WASM converter 2.7.2 controls. Plain pages match at
// 72/144/288/600 DPI; shadows must reuse the same font glyphs and encoding.
for (const route of ["async", "sync"] as const)
for (const [index, family] of ["Arial", "Times New Roman", "Courier New"].entries()) for (const size of [12, 24])
it(`paints decorative body shadows with ${family} ${size} font glyphs (${route})`, async () => {
  const pages = [];
  for (const shadow of [false, true]) {
    const id = index * 6 + (size === 24 ? 2 : 0) + Number(shadow);
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-shadow-font-paint/shadow-paint-${String(id).padStart(2, "0")}.docx`, import.meta.url)));
    const files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    const encoding = family === "Courier New" ? "WinAnsiEncoding" : "Identity-H";
    assert.ok([...pdf.cos.objects.values()].some(({value}) => {
      const entry = value.kind === "dict" ? dictGet(value, "Encoding") : undefined;
      return entry?.kind === "name" && entry.decoded === encoding;
    }), encoding);
    pages.push(pdf.getPage(0));
  }
  const [plain, shadow] = pages;
  assert.equal(shadow!.extractText(), plain!.extractText(), "single authored semantic copy");
  const paint = shadow!.evaluateDisplayList(), control = plain!.evaluateDisplayList();
  const decorative = paint.glyphs.filter(g => g.actualText === "" && g.unicode.trim());
  assert.equal(decorative.map(g => g.unicode).join(""), "MixAb12");
  assert.equal(paint.paths.length, 0, "font rasterization must not use vector outlines");
  const geometry = (glyphs: typeof paint.glyphs) => glyphs.map(g => ({text: g.unicode, matrix: g.matrix.map(v => +v.toFixed(9)), font: g.fontName, size: g.fontSize, color: g.color}));
  const foreground = paint.glyphs.filter(g => g.actualText !== "");
  assert.deepEqual(geometry(foreground), geometry(control.glyphs));
  for (const [index, glyph] of decorative.entries()) {
    const original = foreground.filter(g => g.unicode !== " ")[index]!;
    assert.equal(glyph.fontName, original.fontName);
    assert.equal(glyph.fontSize, original.fontSize);
    assert.deepEqual(glyph.color, {r: 192 / 255, g: 192 / 255, b: 192 / 255});
    assert.ok(glyph.matrix[4] > original.matrix[4]);
    assert.ok(glyph.baselineY < original.baselineY);
  }
  assert.ok(new TextDecoder().decode(shadow!.getRawContentStream()).includes("/Artifact <<"));
});
