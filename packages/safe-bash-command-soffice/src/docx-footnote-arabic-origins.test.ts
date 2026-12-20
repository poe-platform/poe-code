import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import {DocxCellLines} from "./docx-cell-lines.js";
import reference from "./fixtures/docx-footnote-arabic-origins/metrics.json" with {type: "json"};

// Actual Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0. These nine packages differ only in the note XML.
const source = new Uint8Array(await readFile(new URL("./fixtures/docx-footnote-arabic-origins/note.docx", import.meta.url)));
for (const route of ["command", "sync"] as const)
for (const sample of reference.samples)
it(`matches every recorded Arabic footnote origin and script control: ${sample.name} (${route})`, async () => {
  const parts = readZipArchiveEntries(source);
  parts.set("word/footnotes.xml", new TextEncoder().encode(sample.xml));
  const input = createStoredZipArchive(Object.fromEntries(parts)), original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.paths.length, 1);
    const separator = display.paths[0]!, recordedSeparator = sample.paths[0]!;
    assert.deepEqual([separator.fillColor, separator.strokeColor, separator.strokeWidth],
      [recordedSeparator.fillColor, recordedSeparator.strokeColor, recordedSeparator.strokeWidth]);
    assert.equal(separator.segments.length, 1);
    const rect = separator.segments[0]!;
    assert.equal(rect.kind, "rect");
    if (rect.kind === "rect") {
      assert.deepEqual([rect.x, rect.width, rect.height], [90, 144, 0.5]);
      assert.ok(Math.abs(rect.y - recordedSeparator.segments[0]!.y!) < 1e-9);
    }
    if (sample.name.includes("arabic")) assert.deepEqual(display.glyphs.filter(glyph => glyph.fontName.endsWith("DejaVuSans")).map(glyph => glyph.unicode),
      ["م", "لا", "س"], "paint the joined word visually while keeping lam-alef one glyph");
    const actual = [...display.glyphs].sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
    const expectedGlyphs = [...reference.body, ...sample.glyphs];
    assert.equal(actual.length, expectedGlyphs.length);
    for (const [index, glyph] of actual.entries()) {
      const expected = expectedGlyphs[index]!;
      assert.deepEqual([glyph.unicode, glyph.fontName.split("+").at(-1), glyph.fontSize], [expected.text, expected.font, expected.size]);
      assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 1e-9, `${glyph.unicode} x=${glyph.matrix[4]}, expected ${expected.x}`);
      assert.ok(Math.abs(glyph.baselineY - expected.y) < 1e-9, `${glyph.unicode} y=${glyph.baselineY}, expected ${expected.y}`);
      if (glyph.unicode.trim()) assert.ok(glyph.outline?.segments.length);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      route === "command" ? ["input.docx", "input.pdf"] : ["input.docx"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`keeps the Arabic footnote input and prior output intact on ${failure}`, async () => {
  const input = source.slice(), previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error("cancel publication");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    let chunks = 0;
    fs.publish = async (parent, name, bytes, options) => publish(parent, name, (async function* () {
      for await (const chunk of bytes) {
        assert.ok(chunk.length <= 16384);
        chunks++;
        if (failure === "cancel publication") controller.abort(stopped);
        yield chunk;
      }
    })(), options);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    await assert.rejects(async () => createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancel publication" ? (error: unknown) => error === stopped : /byte limit exceeded/);
    if (failure === "cancel publication") assert.ok(chunks > 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const text of ["Before سلام After ", "ABC אבג سلام DEF ", "ABC אבג سَلَامٌ DEF "])
it(`preserves wrapped joining and mark ownership: ${text}`, () => {
  const value = text.repeat(12), bytes = new TextEncoder().encode(value);
  const styles = [{start: 0, length: bytes.length, bold: false, italic: false, size: 12, sizeCs: 11,
    fontFamily: "Arial" as const, fontFamilyCs: "DejaVu Sans" as const}];
  const paragraphs = [false, true].map(note => docxBidiText(value, styles, false,
    new AbortController().signal, "ltr", undefined, true, note)!);
  for (const width of [132, 240, 432]) {
    const spans = paragraphs.map(paragraph => {
      const breaker = new DocxCellLines(width), lines: {start: number; end: number}[] = [];
      let offset = 0;
      for (const character of value) {
        const length = new TextEncoder().encode(character).length;
        for (const {start, end} of breaker.add(character, length, paragraph.widthAt(offset))) lines.push({start, end});
        offset += length;
      }
      const {start, end} = breaker.finish();
      lines.push({start, end});
      return lines;
    });
    assert.deepEqual(spans[1], spans[0], `line breaks at ${width}pt`);
    assert.ok(spans[0]!.length > 1);
    for (const span of spans[0]!) {
      const lines = paragraphs.map(paragraph => paragraph.line(span.start, span.end, width));
      const identities = lines.map(line => line.glyphs.map(glyph => ({id: glyph.id, unicode: glyph.unicode,
        index: glyph.index, advance: glyph.advance, y: glyph.y, cluster: glyph.cluster, actualText: glyph.actualText})));
      assert.deepEqual(identities[1], identities[0], "shaping, source ownership and mark attachment survive wrapping");
    }
  }
});

for (const properties of [{characterSpacing: 20}, {horizontalScale: 150}, {rotation: 270 as const},
  {border: {width: 0.5, space: 1, color: "000000"}}, {autoKerning: true}])
it(`keeps transformed Arabic outside ordinary note painting: ${JSON.stringify(properties)}`, () => {
  const text = "سلام", length = new TextEncoder().encode(text).length;
  const paragraph = docxBidiText(text, [{start: 0, length, bold: false, italic: false, size: 12, sizeCs: 11,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", ...properties}], false,
  new AbortController().signal, "ltr", undefined, true, true)!;
  assert.ok(paragraph.line(0, length).glyphs.every(glyph => glyph.notePaintOffset === undefined));
});
