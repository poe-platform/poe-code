import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

function document(text: string, properties = "<w:bidi/>", styles = "") {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    ...(styles ? {"word/styles.xml": encode(styles)} : {}),
    "word/document.xml": encode(docxDocumentPrefix + `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>` + docxDocumentSuffix)
  });
}
async function convert(input: Uint8Array, limits = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  let stderr = "";
  const execute = async () => createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  return {fs, previous, execute, errors: () => stderr};
}

// Reference: @matbee/libreoffice-converter 2.7.2 createWorkerConverter().convert,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; the PDF reports LibreOffice 24.8.8.
test("mixed Arabic fixture renders joined glyphs in WASM visual order with logical Unicode", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/arabic.docx", import.meta.url))), run = await convert(input);
  assert.equal((await run.execute()).exitCode, 0, run.errors());
  const pdf = PdfDocument.load(await readFuseFile(run.fs, "/input.pdf"));
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("").trim(), "Arabic: ابحرم ملاعلاب");
  const reference = PdfDocument.load(await readFile(new URL("./fixtures/arabic-wasm.pdf", import.meta.url)));
  for (const candidate of [pdf, reference]) {
    const glyphs = candidate.getPage(0).evaluateDisplayList().glyphs;
    const arabic = glyphs.filter(glyph => [...glyph.unicode].some(c => c >= "\u0600" && c <= "\u06ff"));
    const latin = glyphs.filter(glyph => glyph.unicode === "A");
    assert.ok(arabic.length >= 10);
    assert.ok(Math.max(...arabic.map(g => g.matrix[4])) < latin[0]!.matrix[4], "Arabic belongs to the left of the Latin label in an RTL paragraph");
    assert.ok(arabic.every(g => g.fontName.includes("DejaVu")), "Arabic uses a real Arabic font");
  }
  const placed = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => [...g.unicode].some(c => c >= "\u0600" && c <= "\u06ff")).sort((a,b) => a.matrix[4] - b.matrix[4]);
  const oracle = reference.getPage(0).evaluateDisplayList().glyphs.filter(g => [...g.unicode].some(c => c >= "\u0600" && c <= "\u06ff")).sort((a,b) => a.matrix[4] - b.matrix[4]);
  assert.deepEqual(placed.map(g => g.unicode), oracle.map(g => g.unicode));
  for (let i = 0; i < placed.length; i++) {
    assert.ok(Math.abs(placed[i]!.advanceWidth - oracle[i]!.advanceWidth) < 0.02, "joined glyph advances match WASM");
    assert.ok(Math.abs(placed[i]!.matrix[4] - oracle[i]!.matrix[4]) < 1, "Arabic glyph positions match WASM within font fallback spacing");
    assert.ok(placed[i]!.outline, "shaped glyph has an actual outline");
  }
  assert.deepEqual(await readFuseFile(run.fs, "/input.docx"), input);
});

// Compare emitted Unicode in content order. Shaping mirrors punctuation,
// omits bidi controls, and associates marks with the emitted ligature.
for (const [text, properties, logical, painted] of [
  ["مرحبا بالعالم", "<w:bidi/>", "مرحبا بالعالم", "ابحرم ملاعلاب"],
  ["Arabic: مرحبا بالعالم (123), ٤٥٦! End.", "", "Arabic: مرحبا بالعالم )123(, ٤٥٦! End.", "Arabic: ابحرم ملاعلاب )123(, ٤٥٦! End."],
  ["\u202bمرحبا (123) بالعالم\u202c", "", "مرحبا )123( بالعالم", "ابحرم )123( ملاعلاب"],
  ["Start \u2067مرحبا 123\u2069 end.", "", "Start مرحبا 123 end.", "Start ابحرم 123 end."],
  ["مرحبا\u200f بالعالم", "<w:bidi/>", "مرحبا بالعالم", "ابحرم ملاعلاب"],
  ["السَّلَامُ عليكم", "<w:bidi/>", "السَّلاَمُ عليكم", "السَّلاَمُ مكيلع"],
  ["\u200f\u202b\u202c", "", "", ""]
]) test(`Arabic paints Unicode, punctuation, numbers and controls: ${text}`, async () => {
  const input = document(text!, properties), run = await convert(input);
  assert.equal((await run.execute()).exitCode, 0, run.errors());
  const pdf = PdfDocument.load(await readFuseFile(run.fs, "/input.pdf"));
  // Fontkit reuses composed mark glyphs across canonically equivalent input
  // orders. Their source order is carried by the cluster's ActualText.
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("").trim().normalize("NFD"), painted!.normalize("NFD"));
  const source = docxBidiText(text!, [], false, new AbortController().signal, properties ? "rtl" : "ltr")!
    .line(0, new TextEncoder().encode(text).length).glyphs;
  assert.equal(source.map(glyph => glyph.unicode).join("").normalize("NFD"), logical!.normalize("NFD"),
    "logical glyph ownership survives visual painting");
  assert.deepEqual(await readFuseFile(run.fs, "/input.docx"), input);
});

test("Arabic output limits and cancellation preserve existing output and source", async () => {
  const input = document("Arabic: مرحبا بالعالم");
  const limited = await convert(input, {maxOutputBytes: 2000});
  await assert.rejects(limited.execute, /limit/i);
  assert.deepEqual(await readFuseFile(limited.fs, "/input.pdf"), limited.previous);
  assert.deepEqual(await readFuseFile(limited.fs, "/input.docx"), input);
  const controller = new AbortController(); controller.abort(new Error("cancel Arabic"));
  const cancelled = await convert(input, {}, controller.signal);
  await assert.rejects(cancelled.execute, /cancel Arabic/);
  assert.deepEqual(await readFuseFile(cancelled.fs, "/input.pdf"), cancelled.previous);
});

test("Arabic wraps by shaped advances while preserving painted text and line bounds", async () => {
  const text = Array.from({length: 18}, (_, i) => `مرحبا بالعالم (${i}) سلام`).join(" ");
  const run = await convert(document(text, '<w:bidi/><w:ind w:left="5000"/>'));
  assert.equal((await run.execute()).exitCode, 0, run.errors());
  const pdf = PdfDocument.load(await readFuseFile(run.fs, "/input.pdf"));
  const lines = new Map<number, string>();
  for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs)
    lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.ok(lines.size > 3);
  assert.equal([...lines.values()].map(line => line.trim()).join(" "),
    Array.from({length: 18}, (_, i) => `ابحرم ملاعلاب )${i}( سلام`).join(" "));
  const logical = docxBidiText(text, [], false, new AbortController().signal, "rtl")!.line(0, new TextEncoder().encode(text).length);
  assert.equal(logical.glyphs.map(glyph => glyph.unicode).join(""),
    Array.from({length: 18}, (_, i) => `مرحبا بالعالم )${i}( سلام`).join(" "));
  for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) {
    assert.ok(glyph.matrix[4] >= 54 - 1);
    assert.ok(glyph.matrix[4] + glyph.advanceWidth <= 558 - 250 + 1);
  }
});

test("RTL parentheses are mirrored and digit order stays left to right", async () => {
  const run = await convert(document("مرحبا (123) بالعالم"));
  assert.equal((await run.execute()).exitCode, 0, run.errors());
  const pdf = PdfDocument.load(await readFuseFile(run.fs, "/input.pdf"));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const digits = glyphs.filter(g => ["1", "2", "3"].includes(g.unicode)).sort((a,b) => a.matrix[4] - b.matrix[4]);
  assert.equal(digits.map(g => g.unicode).join(""), "123");
  const parentheses = glyphs.filter(g => ["(", ")"].includes(g.unicode)).sort((a,b) => a.matrix[4] - b.matrix[4]);
  assert.equal(parentheses.map(g => g.unicode).join(""), "()");
  assert.ok(parentheses[0]!.matrix[4] < digits[0]!.matrix[4]);
  assert.ok(parentheses[1]!.matrix[4] > digits[2]!.matrix[4]);
});

test("bidi working limits fail before replacing the destination", async () => {
  const run = await convert(document("مرحبا ".repeat(12000)));
  assert.equal((await run.execute()).exitCode, 1);
  assert.match(run.errors(), /bidi.*limit/i);
  assert.deepEqual(await readFuseFile(run.fs, "/input.pdf"), run.previous);
});

test("paragraph bidi inherits styles and direct false restores LTR layout", async () => {
  const styles = '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:bidi/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>';
  for (const reset of ["", '<w:bidi w:val="0"/>']) {
    const run = await convert(document("Arabic: مرحبا بالعالم", `<w:pStyle w:val="Child"/>${reset}`, styles));
    assert.equal((await run.execute()).exitCode, 0, run.errors());
    const glyphs = PdfDocument.load(await readFuseFile(run.fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    const latin = glyphs.find(g => g.unicode === "A")!.matrix[4];
    const arabic = glyphs.filter(g => g.fontName.includes("DejaVu")).map(g => g.matrix[4]);
    assert.ok(reset ? latin < Math.min(...arabic) : latin > Math.max(...arabic));
  }
});
