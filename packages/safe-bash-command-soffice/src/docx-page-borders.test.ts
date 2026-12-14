import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const fixtures = new URL("./fixtures/docx-page-border-single/", import.meta.url);
// Exact strokes, including direction and paint order, recorded from LibreOffice WASM 2.7.2.
const reference: {glyphs: [string, number, number][][]; cases: {input: string; lines: {segments: {kind: string; x: number; y: number}[]; width: number}[]}[]} = JSON.parse(readFileSync(new URL("reference.json", fixtures), "utf8"));

function document(bordered: boolean, pages = 1) {
  const borders = ["top", "left", "bottom", "right"].map(edge => `<w:${edge} w:val="single" w:sz="24" w:space="24" w:color="FF0000"/>`).join("");
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({length: pages}, (_, i) => `<w:p>${i ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}<w:r><w:t>Bordered page</w:t></w:r></w:p>`).join("")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>${bordered ? `<w:pgBorders w:offsetFrom="page">${borders}</w:pgBorders>` : ''}</w:sectPr></w:body></w:document>`)});
}
for (const mode of ["sync", "bytes", "file", "soffice", "libreoffice"] as const) {
  async function convert(input: Uint8Array) {
    const original = input.slice();
    const previous = new TextEncoder().encode("existing PDF"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--convert-to", "pdf", "/doc.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "bytes" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await (mode === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const output = mode === "sync" || mode === "bytes" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
    assert.deepEqual(files.get("/doc.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    if (result.exitCode) assert.deepEqual(output, previous);
    await fs.destroy();
    return {output, exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr};
  }

  // The streaming and synchronous renderers each run the matrix once.
  const cases = mode === "sync" || mode === "soffice" ? reference.cases : reference.cases.filter(fixture => fixture.input === "all-page-sz8.docx");
  for (const fixture of cases) it(`matches inclusive solid border bounds and clockwise corners (${mode}, ${fixture.input})`, async () => {
    const result = await convert(new Uint8Array(await readFile(new URL(fixture.input, fixtures))));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    for (let i = 0; i < pdf.pageCount; i++) {
      const page = pdf.getPage(i), display = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [612, 792]);
      assert.equal(display.paths.length, fixture.lines.length);
      for (const [index, path] of display.paths.entries()) {
        const expected = fixture.lines[index]!;
        assert.equal(path.strokeWidth, expected.width);
        assert.equal(path.lineCap ?? 0, 0);
        assert.deepEqual(path.dashArray ?? [], []);
        assert.deepEqual([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(channel => Math.round(channel * 255)), [208, 32, 48]);
        assert.equal(path.segments.length, expected.segments.length);
        for (const [j, segment] of path.segments.entries()) {
          const recorded = expected.segments[j]!;
          assert.equal(segment.kind, recorded.kind);
          assert.ok("x" in segment && "y" in segment);
          assert.ok(Math.abs(segment.x - recorded.x) < 0.001, `stroke ${index} endpoint ${j} x`);
          assert.ok(Math.abs(segment.y - recorded.y) < 0.001, `stroke ${index} endpoint ${j} y`);
        }
      }
      assert.equal(display.glyphs.length, reference.glyphs[i]!.length);
      for (const [j, [char, x, y]] of reference.glyphs[i]!.entries()) {
        const glyph = display.glyphs[j]!;
        assert.equal(glyph.unicode, char);
        assert.ok(Math.abs(glyph.matrix[4] - x) < 0.11);
        assert.ok(Math.abs(page.height - glyph.baselineY - y) < 0.11);
        assert.ok(glyph.fontName.includes("LiberationSans"));
        assert.equal(glyph.fontSize, 12);
        assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      }
    }
  });

  it(`preserves the native Word page-border fixture (${mode})`, async () => {
    for (const variant of ["red", "none"]) {
      const source = new Uint8Array(await readFile(new URL(`./fixtures/page-border-${variant}.docx`, import.meta.url)));
      const result = await convert(source);
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = PdfDocument.load(result.output), page = pdf.getPage(0), display = page.evaluateDisplayList();
      assert.equal(pdf.pageCount, 1);
      assert.equal(page.width, 612); assert.equal(page.height, 792);
      assert.equal(display.glyphs.map(g => g.unicode).join(""), "Bordered page");
      assert.equal(display.paths.filter(p => p.strokeColor?.r === 1 && p.strokeColor.g === 0 && p.strokeColor.b === 0).length, variant === "red" ? 4 : 0);
    }
  });

  // File SDK and alias wiring are covered by the native fixture above.
  if (mode !== "file" && mode !== "libreoffice") it(`preserves solid page frames without changing text layout (${mode})`, async () => {
    for (const pages of [1, 2]) {
      const plain = await convert(document(false, pages)), framed = await convert(document(true, pages));
      assert.equal(plain.exitCode, 0, plain.stderr);
      assert.equal(framed.exitCode, 0, framed.stderr);
      const pdf = PdfDocument.load(framed.output), control = PdfDocument.load(plain.output);
      assert.equal(pdf.pageCount, pages);
      for (let i = 0; i < pages; i++) {
        const page = pdf.getPage(i), display = page.evaluateDisplayList(), before = control.getPage(i).evaluateDisplayList();
        assert.equal(page.width, 612); assert.equal(page.height, 792);
        assert.equal(display.glyphs.map(g => g.unicode).join(""), "Bordered page");
        assert.deepEqual(display.glyphs.map(g => [g.unicode, g.matrix]), before.glyphs.map(g => [g.unicode, g.matrix]));
        assert.equal(before.paths.length, 0);
        const paths = display.paths.filter(p => p.strokeColor);
        assert.equal(paths.length, 4);
        for (const path of paths) {
          assert.equal(path.strokeWidth, 3);
          assert.deepEqual([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b], [1, 0, 0]);
        }
        assert.deepEqual(paths.map(p => p.segments.slice(-2)), [
          [{kind: "move", x: 24, y: 766.5}, {kind: "line", x: 587.95, y: 766.5}],
          [{kind: "move", x: 586.45, y: 768}, {kind: "line", x: 586.45, y: 24.05}],
          [{kind: "move", x: 587.95, y: 25.55}, {kind: "line", x: 24, y: 25.55}],
          [{kind: "move", x: 25.5, y: 24.05}, {kind: "line", x: 25.5, y: 768}]
        ]);
      }
    }
  });
}

for (const failure of ["cancel", "input limit", "output limit"] as const) it(`preserves bordered page input and output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(true), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel page border publication");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  await fs.destroy();
});
