import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli, createStoredZipArchive} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
// These six whole/split pairs have identical ink in the recorded LibreOffice
// WASM 24.8.8.0.0 output (converter 2.7.2); retain the original source runs.
for (const route of ["command", "file", "async", "sync"] as const) test(`Latin run boundaries preserve glyph geometry through ${route}`, async () => {
  for (const style of ["plain", "smallCaps", "bold"]) for (const mark of ["acute", "dot"]) {
    const results = [];
    for (const variant of ["whole", "split"]) {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-latin-boundaries/${style}-${mark}-${variant}.docx`, import.meta.url)));
      const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      try {
        const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
          : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
            : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const pdf = PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
        results.push({text: pdf.extractPages({mode: "raw"}), glyphs: pdf.getPage(0).evaluateDisplayList().glyphs.map(g => ({unicode: g.unicode, matrix: g.matrix, size: g.fontSize, advance: g.advanceWidth, font: g.fontName}))});
        assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
        assert.deepEqual(files.get("/input.docx"), original);
      } finally {await fs.destroy();}
    }
    assert.deepEqual(results[1], results[0], `${style} ${mark}`);
  }
});
for (const mark of ["́", "̇"]) test(`wrapped cluster ${mark} keeps source offsets and mark paint`, () => {
  const text = `Before q${mark} After`, signal = new AbortController().signal;
  const base = {start: 0, length: 8, size: 12, bold: true, italic: false, smallCaps: true, color: "000000"};
  const accent = {...base, start: 8, length: 2, color: "FF0000"};
  const after = {...base, start: 10, length: 6};
  const split = docxBidiText(text, [base, accent, after], false, signal)!;
  const whole = docxBidiText(text, [{...base, length: 16}], false, signal)!;
  const geometry = (line: ReturnType<typeof whole.line>) => line.glyphs.map(g => ({x: g.x, y: g.y, size: g.size, advance: g.advance, id: g.id, index: g.index}));
  assert.deepEqual(geometry(split.line(7, 16)), geometry(whole.line(7, 16)));
  assert.equal(split.line(7, 16).glyphs[1]!.style, accent);
  assert.equal(split.fontAt(8)!.style, accent);
  assert.equal(split.widthAt(8), 0);
});
test("composable accent retains its separate color", () => {
  const base = {start: 0, length: 1, size: 12, bold: false, italic: false, color: "000000"};
  const accent = {...base, start: 1, length: 2, color: "FF0000"};
  const shaped = docxBidiText("é", [base, accent], false, new AbortController().signal)!;
  const glyphs = shaped.line(0, 3).glyphs;
  assert.equal(glyphs.length, 2);
  assert.equal(glyphs[0]!.style, base);
  assert.equal(glyphs[1]!.style, accent);
  assert.equal(glyphs[1]!.advance, 0);
});

test("wrapped PDF keeps accent color and following text positions", () => {
  const run = (text: string, color = "000000") => `<w:r><w:rPr><w:sz w:val="24"/><w:smallCaps/><w:color w:val="${color}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const outputs = [false, true].map(split => {
    const body = (split ? run("q") + run("̇", "FF0000") + run(" After ") : run("q̇ After ")).repeat(30);
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:ind w:left="5000"/></w:pPr>${body}</w:p></w:body></w:document>`)});
    const files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    return PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  });
  assert.ok(new Set(outputs[1]!.map(g => g.baselineY)).size > 1);
  assert.deepEqual(outputs[1]!.map(g => [g.unicode, g.matrix, g.fontSize, g.advanceWidth]), outputs[0]!.map(g => [g.unicode, g.matrix, g.fontSize, g.advanceWidth]));
  for (const glyph of outputs[1]!) assert.deepEqual(glyph.color, {r: glyph.unicode === "̇" ? 1 : 0, g: 0, b: 0});
});
for (const change of [{bold: true}, {size: 20}, {horizontalScale: 50}, {characterSpacing: 40}]) test(`accent keeps a real formatting boundary ${JSON.stringify(change)}`, () => {
  const base = {start: 0, length: 1, size: 12, bold: false, italic: false};
  const accent = {...base, start: 1, length: 2, ...change};
  const signal = new AbortController().signal;
  const split = docxBidiText("q̇", [base, accent], false, signal)!;
  const isolated = docxBidiText("̇", [{...accent, start: 0}], false, signal)!;
  const mark = split.line(0, 3).glyphs[1]!, own = isolated.line(0, 2).glyphs[0]!;
  assert.equal(mark.style, accent);
  assert.equal(mark.font, own.font);
  assert.equal(mark.size, own.size);
  assert.equal(mark.y, own.y);
  assert.equal(mark.x, split.widthAt(0) + own.x);
});
