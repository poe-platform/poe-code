import assert from "node:assert/strict";
import { it } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommands, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "", size = 20) => `<x:r><x:rPr><x:rFonts x:ascii="Helvetica"/><x:sz x:val="${size * 2}"/>${properties}</x:rPr><x:t xml:space="preserve">${text}</x:t></x:r>`;
const docx = (body: string, styles = "", width = 12240) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<x:document xmlns:x="${namespace}" xmlns:foreign="urn:other"><x:body>${body}<x:sectPr><x:pgMar x:left="1080" x:right="1080"/><x:pgSz x:w="${width}"/></x:sectPr></x:body></x:document>`),
  "word/styles.xml": new TextEncoder().encode(`<x:styles xmlns:x="${namespace}">${styles}</x:styles>`)
});

for (const convert of [runSofficeCliSync, runSofficeCli]) it(`renders mixed small caps with native 80% lowercase sizing and unchanged controls (${convert.name})`, async () => {
  const cases = [
    ["<x:smallCaps/>", true], ["", false],
    ...["true", "1", "on", "false", "0", "off"].map(value => [`<x:smallCaps x:val="${value}"/>`, ["true", "1", "on"].includes(value)] as const),
    ['<foreign:smallCaps/>', false], ['<x:smallCaps foreign:val="false"/>', true]
  ] as const;
  const input = docx(cases.map(([property]) => `<x:p>${run("AbCdEf", property)}${run(" Tail", "<x:i/>", 12)}</x:p><x:p>${run("Ordinary MiXeD", "", 11)}</x:p>`).join(""));
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const independent = await PDFDocument.create(), font = await independent.embedFont(StandardFonts.Helvetica);
  let offset = 0;
  for (const [, active] of cases) {
    let x = 54.1;
    const baseline = glyphs[offset]!.baselineY;
    // LibreOffice 24.2.7.2 native PDF: ABCDEF, 20/16/20/16/20/16 pt, common baseline.
    for (const [i, char] of [...(active ? "ABCDEF" : "AbCdEf")].entries()) {
      const glyph = glyphs[offset++]!, size = active && i % 2 ? 16 : 20;
      assert.equal(glyph.unicode, char);
      assert.equal(glyph.fontSize, size);
      assert.equal(glyph.baselineY, baseline);
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.02);
      // The buffered route embeds Liberation Sans, whose advances differ by <0.02pt.
      x += font.widthOfTextAtSize(char, size);
    }
    const tail = glyphs.slice(offset, offset += 5);
    assert.equal(tail.map(g => g.unicode).join(""), " Tail");
    assert.ok(tail.every(g => g.fontSize === 12 && ["Helvetica-Oblique", "LiberationSans-Italic"].includes(g.fontName) && g.baselineY === baseline));
    const ordinary = glyphs.slice(offset, offset += 14);
    assert.equal(ordinary.map(g => g.unicode).join(""), "Ordinary MiXeD");
    assert.ok(ordinary.every(g => g.fontSize === 11));
  }
  assert.deepEqual(files.get("/input.docx"), original);
  assert.equal((await convert(["--convert-to", "txt", "/input.docx"], files)).exitCode, 0);
  assert.ok(new TextDecoder().decode(files.get("/input.txt")).includes("AbCdEf"));
});

for (const convert of [runSofficeCliSync, runSofficeCli]) it(`inherits small caps and resets direct false without leaking to the next paragraph (${convert.name})`, async () => {
  const styles = '<x:style x:type="paragraph" x:styleId="Small"><x:rPr><x:smallCaps/></x:rPr></x:style>';
  const input = docx(`<x:p><x:pPr><x:pStyle x:val="Small"/></x:pPr>${run("Ab")}${run("Cd", '<x:smallCaps x:val="off"/>')}</x:p><x:p>${run("Ef")}</x:p>`, styles);
  const files = new Map([["/input.docx", input]]);
  assert.equal((await convert(["--convert-to", "pdf", "/input.docx"], files)).exitCode, 0);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize]), [["A", 20], ["B", 16], ["C", 20], ["d", 20], ["E", 20], ["f", 20]]);
});

for (const convert of [runSofficeCliSync, runSofficeCli]) it(`uses paragraph sizes for small caps without explicit run sizes (${convert.name})`, async () => {
  const input = docx('<x:p><x:r><x:rPr><x:smallCaps/></x:rPr><x:t>Ab</x:t></x:r></x:p>' +
    '<x:p><x:pPr><x:pStyle x:val="Heading1"/></x:pPr><x:r><x:rPr><x:smallCaps/></x:rPr><x:t>Cd</x:t></x:r></x:p>');
  const files = new Map([["/input.docx", input]]);
  assert.equal((await convert(["--convert-to", "pdf", "/input.docx"], files)).exitCode, 0);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize]), [["A", 11], ["B", 8.8], ["C", 18], ["D", 14.4]]);
});

for (const convert of [runSofficeCliSync, runSofficeCli]) it(`wraps small caps using painted sizes and keeps Unicode expansion offsets (${convert.name})`, async () => {
  const text = "Ww éß ẞ ".repeat(5);
  const inputs = [docx(`<x:p>${run(text, "<x:smallCaps/><x:b/>")}${run("Tail", "<x:i/>", 12)}</x:p>`, "", 4160),
    docx(`<x:p>${[...text].map(char => run(char.replaceAll("ß", "ẞ").toUpperCase(), "<x:b/>", char === char.toUpperCase() ? 20 : 16)).join("")}${run("Tail", "<x:i/>", 12)}</x:p>`, "", 4160)];
  const outputs = [];
  for (const input of inputs) {
    const files = new Map([["/input.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    outputs.push(Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontSize, g.fontName, g.matrix.map(n => Math.round(n * 1e6) / 1e6), g.baselineY, g.bbox.map(n => Math.round(n * 1e6) / 1e6)])));
  }
  assert.deepEqual(outputs[0], outputs[1]);
});

for (const failure of ["output limit", "cancellation"] as const) it(`preserves small-cap source and existing output on ${failure}`, async () => {
  const input = docx(`<x:p>${run("AbCdEf", "<x:smallCaps/>")}</x:p>`), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommands(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {})[0]!;
  await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
