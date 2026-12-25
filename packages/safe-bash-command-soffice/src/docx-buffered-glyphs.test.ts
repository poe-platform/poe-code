import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, PdfPage, type PdfContentNode} from "@poe-code/pdf-ast";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";

const source = await readFile(new URL("./fixtures/docx-buffered-glyphs/body.docx", import.meta.url));
const phrase = "Alpha beta gamma delta. ";
// Bound full-page serialization while retaining the authored glyphs.

for (const route of ["sync", "async"] as const)
for (const repeats of route === "sync" ? [8, 16, 32, 64] : [8])
it(`bounds buffered glyph page writes: ${repeats * phrase.length} characters (${route})`, async t => {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("word/document.xml")).replace(phrase.repeat(8), phrase.repeat(repeats))));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice();
  const files = new Map([["/input.docx", input]]);
  // Count actual stream projections, including internal drawing calls.
  const prototype = PdfPage.prototype as unknown as {writeContentAst(nodes: PdfContentNode[], compress?: boolean): void};
  const write = prototype.writeContentAst;
  let writes = 0, nodes = 0;
  t.mock.method(prototype, "writeContentAst", function(this: PdfPage, content: PdfContentNode[], compress?: boolean) {
    writes++; nodes += content.length;
    return write.call(this, content, compress);
  });
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.ok(writes <= 3, `${writes} complete page writes`);
  assert.ok(nodes <= repeats * phrase.length * 2, `${nodes} serialized nodes`);
  const output = files.get("/input.pdf")!;
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), phrase.repeat(repeats).trimEnd());
});

it("preserves separate paints across pages, fonts, colors, sizes and explicit spacing", async () => {
  const input = await readFile(new URL("./fixtures/docx-buffered-glyphs/mixed-pages.docx", import.meta.url));
  const files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.pdf")!;
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 2);
  const first = pdf.getPage(0).evaluateDisplayList().glyphs, second = pdf.getPage(1).evaluateDisplayList().glyphs;
  assert.equal(first.map(g => g.unicode).join(""), phrase.repeat(8) + "Mixed bold spacingitalic tight");
  assert.equal(second.map(g => g.unicode).join(""), phrase.repeat(8).trimEnd());
  const bold = first.slice(phrase.length * 8, phrase.length * 8 + "Mixed bold spacing".length);
  const italic = first.slice(phrase.length * 8 + "Mixed bold spacing".length);
  assert.ok(bold.every(g => g.fontSize === 14 && g.fontName.includes("Bold") && g.color.r === 0.8 && Math.abs(g.color.g - 0.2) < 0.001 && Math.abs(g.color.b - 17 / 255) < 0.001));
  assert.ok(italic.every(g => g.fontSize === 9 && g.fontName.includes("Italic")));
  assert.ok(second.every(g => g.fontSize === 12 && g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
  assert.ok(Math.abs(bold[1]!.matrix[4] - bold[0]!.matrix[4] - bold[0]!.advanceWidth - 1) < 0.1);
  assert.ok(Math.abs(italic[1]!.matrix[4] - italic[0]!.matrix[4] - italic[0]!.advanceWidth + 0.5) < 0.1);
});

it("leaves source and previous output intact when a buffered glyph batch fails", t => {
  const input = new Uint8Array(source), original = input.slice(), previous = new TextEncoder().encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const ensureFont = PdfPage.prototype.ensureTrueTypeFontResource;
  let glyphs = 0;
  t.mock.method(PdfPage.prototype, "ensureTrueTypeFontResource", function(this: PdfPage, ...args: Parameters<typeof ensureFont>) {
    if (++glyphs === 10) throw new Error("glyph resource failed");
    return ensureFont.apply(this, args);
  });
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /glyph resource failed/);
  assert.equal(glyphs, 10);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(files.get("/input.pdf"), previous);
});
