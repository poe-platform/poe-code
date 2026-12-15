import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, PdfPage, type PdfContentNode} from "@poe-code/pdf-ast";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";

const source = await readFile(new URL("./fixtures/docx-buffered-glyphs/body.docx", import.meta.url));
const phrase = "Alpha beta gamma delta. ";
// Current buffered output, independently matched to LibreOffice WASM text and
// 144/288-DPI pixels. Preserve every glyph matrix, font mapping and PDF byte.
const hashes = new Map([
  [8, "3c212818e0420eed8ac945159c3285330737e3923a622e9c90aa63a0a3d5528d"],
  [16, "7b8805ebb80bdb5dc39918da34c8bc5c5d42ea045a93982b338c92693c381fda"],
  [32, "ef500510658afe6fc954798f12ffda5e5b748b6c04225f7c73c127570ca04b8d"],
  [64, "687d06ed4e76cdf672fa43caf0e757483898ae24ed93111096f99127abdab7fd"]
]);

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
  if (route === "sync") assert.equal(createHash("sha256").update(output).digest("hex"), hashes.get(repeats));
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
  assert.equal(createHash("sha256").update(output).digest("hex"), "b4314c9d3c3485e1c95b0adf2cbea7937e3f6cb8358ac826fef8bbbacebb9708");
  assert.equal(PdfDocument.load(output).pageCount, 2);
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
