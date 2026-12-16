import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument, cosString, decodeStreamObject, dictGet, parseContentOperators, serializeCosNodeBytes} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";
import {docxDocumentPrefix, docxDocumentSuffix, docxMetadata} from "./docx-parts.js";
import {drawDocxBidiLine} from "./docx-bidi-pdf.js";
import {docxBidiText} from "./docx-bidi.js";

const encode = (text: string) => new TextEncoder().encode(text);
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
function document(runs: string[], rtl: boolean) {
  return createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    "word/document.xml": encode(`${docxDocumentPrefix}<w:p><w:pPr>${rtl ? "<w:bidi/>" : ""}</w:pPr>${runs.map((text, index) => `<w:r><w:rPr><w:rFonts w:ascii="DejaVu Sans" w:hAnsi="DejaVu Sans" w:cs="DejaVu Sans"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:color w:val="${index % 2 ? "FF0000" : "000000"}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p>${docxDocumentSuffix}`)
  });
}

// Inspect serialized operators as well as extracted text: repeated per-glyph
// replacements would duplicate a cluster in readers that honor ActualText.
function spans(pdf: PdfDocument) {
  const spans: {text: Uint8Array; glyphs: number}[] = [];
  const forms = pdf.cos.resolveDict(dictGet(pdf.getPage(0).getResourcesDict(), "XObject"))!;
  for (const entry of forms.entries) {
    const stream = pdf.cos.resolve(entry.value)!;
    assert.equal(stream.kind, "stream");
    if (stream.kind !== "stream") continue;
    let current: typeof spans[number] | undefined;
    for (const op of parseContentOperators(decodeStreamObject(stream))) {
      if (op.operator === "BDC") {
        assert.equal(current, undefined, "cluster replacements do not nest");
        const properties = op.operands[1]!;
        assert.equal(properties.kind, "dict");
        const text = properties.kind === "dict" ? dictGet(properties, "ActualText") : undefined;
        assert.equal(text?.kind, "string");
        if (text?.kind === "string") {current = {text: text.bytes, glyphs: 0}; spans.push(current);}
      } else if (op.operator === "EMC") current = undefined;
      else if (op.operator === "Tj" && current) current.glyphs++;
    }
    assert.equal(current, undefined, "cluster span closes in its form");
  }
  return spans;
}

// LibreOffice WASM 2.7.2 (wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0)
// gives each base/mark cluster one ActualText span. PDFium extracts these
// isolated clusters in source order; Latin context has a different reader order.
const clusters = ["بَ", "بّ", "بِ", "بُ", "بْ", "بَّ", "بَّ", "لَا"];
for (const route of ["command", "sync"] as const) for (const rtl of [false, true])
test(`Arabic extraction spans own one cluster (${route}, RTL=${rtl})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const text of [...clusters, "ب", "لا"]) {
      const input = document([text], rtl), original = input.slice(), files = new Map([["/input.docx", input]]);
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      if (clusters.includes(text)) {
        assert.ok(glyphs.length >= 2);
        assert.deepEqual(glyphs.map(glyph => glyph.actualText), glyphs.map(() => text), text);
        assert.deepEqual(spans(pdf), [{text: cosString(text).bytes, glyphs: glyphs.length}]);
      } else assert.ok(glyphs.every(glyph => glyph.actualText === undefined));
      assert.equal(pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))).join("\n"), text);
      assert.deepEqual(input, original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    }
  } finally {await fs.destroy();}
});

for (const rtl of [false, true]) test(`buffered adjacent Arabic clusters retain separate spans and paint (${rtl})`, async () => {
  const runs = ["بَ", "بُ", " (بِ)"], input = document(runs, rtl), original = input.slice();
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(spans(pdf).filter(span => span.glyphs > 1), ["بَ", "بُ", "بِ"].map(text => ({text: cosString(text).bytes, glyphs: 2})));
  assert.equal(glyphs.filter(glyph => glyph.actualText === "بُ").length, 2);
  assert.deepEqual(files.get("/input.docx"), original);
});

test("Arabic cluster source ownership retains lam-alef marks at their logical index", () => {
  const text = "لَا بَ", line = docxBidiText(text, [], false, new AbortController().signal)!.line(0, encode(text).length);
  assert.deepEqual(line.glyphs.map(glyph => [glyph.unicode, glyph.index]), [["لا", 0], ["َ", 1], [" ", 3], ["ب", 4], ["َ", 5]]);
  for (const text of ["بَّ", "بَّ", "بُُ"]) {
    const glyphs = docxBidiText(text, [], false, new AbortController().signal)!.line(0, encode(text).length).glyphs;
    assert.deepEqual(glyphs.map(glyph => glyph.index), glyphs.length === 2 ? [0, 1] : [0, 1, 2]);
  }
});

for (const rtl of [false, true]) test(`Arabic spans stay local in surrounding text (${rtl})`, () => {
  // Actual WASM/PDFium strings: LTR "A َب Z", RTL "Z َب A";
  // both Arabic contexts read "سالم بَ عالم". Do not normalize the oracle.
  for (const text of ["A بَ Z", "سلام بَ عالم", "بَ بَ", "بَتُ", "ب\u200fَ"]) {
    const input = document([text], rtl), files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    const expected = text === "بَ بَ" ? ["بَ", "بَ"] : text === "بَتُ" ? ["بَ", "تُ"] : ["بَ"];
    assert.deepEqual(spans(pdf).filter(span => span.glyphs > 1), expected.map(text => ({text: cosString(text).bytes, glyphs: 2})));
  }
});

for (const paint of ["plain", "outline", "emboss", "imprint", "rotation"] as const)
test(`cluster metadata preserves glyph outlines, positions, colors and paint order (${paint})`, () => {
  const text = "بَ بُ لَا", size = 12;
  const style = {start: 0, end: text.length, length: encode(text).length, bold: false, italic: false, size, color: "336699", ...(paint === "plain" ? {} : {[paint]: true})};
  const line = docxBidiText(text, [style], false, new AbortController().signal)!.line(0, encode(text).length);
  const outputs = [true, false].map(metadata => {
    const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
    const glyphs = line.glyphs.map(glyph => {const copy = {...glyph}; if (!metadata) delete copy.cluster; return copy;});
    drawDocxBidiLine(doc, page, {width: line.width, images: [], borders: line.borders, glyphs}, 54, 700, size);
    const pdf = PdfDocument.load(doc.save()), loaded = pdf.getPage(0);
    const forms = pdf.cos.resolveDict(dictGet(loaded.getResourcesDict(), "XObject"))!;
    const operators = forms.entries.flatMap(entry => {
      const stream = pdf.cos.resolve(entry.value)!;
      assert.equal(stream.kind, "stream");
      return stream.kind === "stream" ? [...parseContentOperators(decodeStreamObject(stream))].filter(op => op.operator !== "BDC" && op.operator !== "EMC").map(op => ({operator: op.operator, operands: op.operands.map(value => serializeCosNodeBytes(value))})) : [];
    });
    return {operators, glyphs: loaded.evaluateDisplayList().glyphs.map(glyph => ({unicode: glyph.unicode, matrix: glyph.matrix, outline: glyph.outline, color: glyph.color}))};
  });
  assert.deepEqual(outputs[0], outputs[1]);
});
