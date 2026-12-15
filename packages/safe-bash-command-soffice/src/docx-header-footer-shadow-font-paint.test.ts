import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { runSofficeCli, runSofficeCliSync } from "./index.js";

// Matbee LibreOffice WASM 2.7.2: 11pt header/footer controls.
// Compare the target region independently of body text origins.
for (const route of ["async", "sync"] as const)
for (const story of ["header", "footer"] as const)
for (const [family, fontName] of [["arial", "LiberationSans"], ["times", "LiberationSerif"], ["courier", "LiberationMono"]] as const)
for (const color of ["000000", "3466A3"])
it(`paints ${family} ${color} ${story} shadows with the foreground font (${route})`, async () => {
  const pages = [];
  for (const effect of ["plain", "shadow"]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-header-footer-shadow-font-paint/story-shadow-glyph-${story}-${family}-${color}-${effect}.docx`, import.meta.url)));
    const original = input.slice(), files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    pages.push(PdfDocument.load(files.get("/input.pdf")!).getPage(0));
  }
  const [plain, shadow] = pages;
  assert.equal(shadow!.extractText(), plain!.extractText(), "one semantic copy");
  const display = shadow!.evaluateDisplayList(), control = plain!.evaluateDisplayList();
  const decorative = display.glyphs.filter(g => g.actualText === "");
  assert.equal(decorative.length, 1, "the shadow is a font glyph, not a path");
  const foreground = display.glyphs.filter(g => g.actualText !== "");
  const geometry = (glyphs: typeof display.glyphs) => glyphs.map(g => ({text: g.unicode, font: g.fontName, matrix: g.matrix, size: g.fontSize, color: g.color, width: g.advanceWidth}));
  assert.deepEqual(geometry(foreground), geometry(control.glyphs), "body and foreground unchanged");
  assert.deepEqual(display.paths, control.paths, "no glyph outline paths added");
  const target = foreground.find(g => g.unicode === "t" && g.fontSize === 11)!;
  const glyph = decorative[0]!;
  assert.equal(target.fontName.split("+").at(-1), fontName);
  assert.equal(glyph.fontName, target.fontName);
  assert.equal(glyph.fontSize, target.fontSize);
  assert.equal(glyph.unicode, "t");
  const top = story === "header" ? {arial: 46.3, times: 46.25, courier: 45.15}[family]
    : {arial: 753.65, times: 753.6, courier: 752.7}[family];
  assert.ok(Math.abs(target.matrix[4] - 90.1) < 0.0001);
  assert.ok(Math.abs(shadow!.height - target.baselineY - top) < 0.0001);
  assert.ok(Math.abs(glyph.matrix[4] - target.matrix[4] - 0.5) < 0.0001);
  assert.ok(Math.abs(glyph.baselineY - target.baselineY + 0.5) < 0.0001);
  const gray = color === "000000" ? 192 / 255 : 0;
  assert.deepEqual(glyph.color, {r: gray, g: gray, b: gray}, "preserve exact intended gray");
  assert.ok(display.operations!.findIndex(op => op.value === glyph) < display.operations!.findIndex(op => op.value === target));
});
