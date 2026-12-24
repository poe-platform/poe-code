import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-kerned-courier-spaces/metrics.json" with {type: "json"};

// Actual @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Recorded glyph origins;
// original complete-PDF hashes were reproduced with the pinned PDF 0.0.76 runtime
// before recording page paint, which excludes PDF metadata.
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
for (const route of ["sync", "command"] as const)
for (const sample of reference) it(`keeps selected blank glyphs: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-kerned-courier-spaces/${sample.name}.docx`, import.meta.url)));
  assert.equal(hash(input), sample.inputSha256);
  const name = `odt-blank-height-isolation-${sample.name}`;
  const path = `/${name}.docx`, output = `/output/${name}.pdf`;
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", path];
  const files = new Map([[path, input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, path, input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    assert.equal(hash(files.get(path)!), sample.inputSha256);
    assert.equal(hash(await readFuseFile(fs, path)), sample.inputSha256);
    const bytes = route === "sync" ? files.get(output)! : await readFuseFile(fs, output);
    const unchanged = sample[`${route}Sha256`];
    const pdf = PdfDocument.load(bytes), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    // Normalize the former six-decimal PDF color encoding only.
    const paint = sample[`${route}PaintSha256`];
    if (paint) assert.deepEqual(pdf.getPages().map(page => hash(new TextEncoder().encode(JSON.stringify({width: page.width, height: page.height, display: page.evaluateDisplayList()}, (key, value: unknown) => ["r", "g", "b"].includes(key) && typeof value === "number" ? Number(value.toFixed(6)) : value)))), paint, "qualified page paint");
    assert.equal(pdf.pageCount, 1);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g[0]).join(""));
    for (const [i, glyph] of glyphs.entries()) {
      const [character, origin, font, size] = sample.glyphs[i]!;
      assert.equal(glyph.unicode, character);
      assert.equal(glyph.fontName.split("+").at(-1), font);
      assert.equal(glyph.fontSize, size);
      if (!unchanged && i === 1) assert.equal(glyph.charCode, 3, "PDF uses the blank outline");
      // Recorded controls retain their small raw-metric/PDF-origin differences.
      const tolerance = unchanged ? 0.03 : 0.0001;
      assert.ok(Math.abs(glyph.matrix[4] - (origin as number[])[0]!) < tolerance, `glyph ${i} x=${glyph.matrix[4]}, expected ${(origin as number[])[0]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - (origin as number[])[1]!) < 0.0001);
    }
  } finally {await fs.destroy();}
});

for (const [blank, advance] of [["\u2002", 6], ["\u2003", 12], ["\u2009", 2.4], ["\u202f", 3.6]] as const)
for (const [bold, italic] of [[false, false], [true, false], [false, true], [true, true]] as const)
it(`retains selected Courier ${bold ? "bold" : "regular"} ${italic ? "italic" : "upright"} glyph and advance through shaping for U+${blank.codePointAt(0)!.toString(16)}`, () => {
  const text = `A ${blank} B`, length = new TextEncoder().encode(text).length;
  const paragraph = docxBidiText(text, [{start: 0, length, bold, italic, fontFamily: "Courier", size: 12, autoKerning: true}], false, new AbortController().signal)!;
  const line = paragraph.line(0, length);
  assert.equal(line.glyphs.map(g => g.unicode).join(""), text);
  for (const glyph of line.glyphs) {
    assert.equal(glyph.font.postScriptName, `LiberationMono${bold ? italic ? "-BoldItalic" : "-Bold" : italic ? "-Italic" : ""}`);
    assert.equal(glyph.id, glyph.font.getGlyphId(glyph.unicode.codePointAt(0)!));
    if (glyph.unicode === blank) {
      assert.equal(glyph.id, 3, "selected blank outline, not .notdef");
      assert.ok(Math.abs(glyph.advance - advance) < 0.000001);
    }
    if (glyph.unicode === " ") assert.equal(glyph.advance, 7.201171875, "ordinary spaces retain their shaped advance");
  }
});

it("keeps ordinary and typographic blanks distinct in a kerned PDF", () => {
  const text = "A \u2002 \u2003 \u2009 \u202f B";
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/><w:kern w:val="2"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 0);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), text);
  const advances = new Map([[" ", 7.2], ["\u2002", 6], ["\u2003", 12], ["\u2009", 2.4], ["\u202f", 3.6]]);
  for (const glyph of glyphs) {
    assert.equal(glyph.fontName, "LiberationMono");
    const advance = advances.get(glyph.unicode);
    if (advance !== undefined) {
      assert.equal(glyph.charCode, 3);
      assert.ok(Math.abs(glyph.advanceWidth - advance) < 0.000001);
    }
  }
});

it("keeps shaped blank working bounds and cancellation", () => {
  const text = "A\u2002B\u2003C", length = new TextEncoder().encode(text).length;
  const style = {start: 0, length, bold: false, italic: false, fontFamily: "Courier" as const, size: 12, autoKerning: true};
  const controller = new AbortController();
  assert.throws(() => docxBidiText(text.repeat(13108), [style], false, controller.signal), /paragraph working limit/);
  assert.throws(() => docxBidiText(text, Array.from({length: 65537}, () => style), false, controller.signal), /style working limit/);
  const paragraph = docxBidiText(text, [style], false, controller.signal)!;
  controller.abort();
  assert.throws(() => paragraph.line(0, length), {name: "AbortError"});
  assert.throws(() => docxBidiText(text, [style], false, controller.signal), {name: "AbortError"});
});

it("rejects unqualified blanks without replacing the existing synchronous PDF", () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:kern w:val="2"/></w:rPr><w:t>A\u2002B\u2000C</w:t></w:r></w:p></w:body></w:document>')});
  const previous = Uint8Array.of(1, 2, 3), original = input.slice();
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /E_CAPABILITY/);
  assert.deepEqual([...files.keys()], ["/input.docx", "/input.pdf"]);
  assert.deepEqual(files.get("/input.pdf"), previous);
  assert.deepEqual(files.get("/input.docx"), original);
});
