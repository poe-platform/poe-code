import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { CosByteLexer, parseContentOperators, PdfDocument, type PdfPlacedGlyph, type PdfEvaluatedPath } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function geometry(glyph: PdfPlacedGlyph) {
  return {text: glyph.unicode, matrix: glyph.matrix, size: glyph.fontSize, font: glyph.fontName, color: glyph.color, width: glyph.advanceWidth};
}
function shadowContour(path: PdfEvaluatedPath, glyph: PdfPlacedGlyph, offset: number, color = 192) {
  assert.deepEqual(Object.values(path.fillColor!).map(value => Math.round(value * 255)), [color, color, color]);
  const foreground = glyph.outline!;
  assert.equal(path.segments.length, foreground.segments.length);
  for (const [index, segment] of path.segments.entries()) {
    const original = foreground.segments[index]!;
    assert.equal(segment.kind, original.kind);
    for (const key of ["x", "x1", "x2", "y", "y1", "y2"] as const) {
      if (key in segment && key in original) {
        const value = (segment as unknown as Record<string, number>)[key]!;
        const expected = (original as unknown as Record<string, number>)[key]! + (key.startsWith("x") ? offset : -offset);
        assert.ok(Math.abs(value - expected) < 0.001, `${index}/${key}: ${value} != ${expected}`);
      }
    }
  }
}

// Recorded LibreOffice WASM 24.8.8.0, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: black Arial shadows are
// RGB(192,192,192), 1.1pt right/down at 24pt and 0.5pt at 12pt.
for (const route of ["command", "file", "async", "sync"] as const)
for (const variant of ["plain", "direct", "off", "inherited", "reset", "small"]) {
  it(`preserves table shadow ${variant} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-shadow/shadow-context-next-table-${variant}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList(), {glyphs} = display;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before HH HH AfterSecond body paragraph.");
    assert.equal(page.extractText().split("HH HH").length, 2, "authored text occurs once");
    assert.ok(Math.abs(glyphs[7]!.matrix[4] - 128.8) < 0.11);
    // Preserve the buffered renderer's separately tracked plain table pitch.
    assert.equal(glyphs[7]!.baselineY, (variant === "small" ? 708.75 : 697.45) - (route === "sync" ? 11 : 0));
    assert.ok(Math.abs(glyphs[18]!.baselineY - ((variant === "small" ? 682.9 : 669.1) - (route === "sync" ? 14 : 0))) < 0.002);
    const bytes = page.getRawContentStream(), lexer = new CosByteLexer(bytes), operators: string[] = [];
    for (let token = lexer.nextToken(); token; token = lexer.nextToken()) if (token.kind === "keyword") operators.push(token.value);
    assert.deepEqual(operators, [...parseContentOperators(bytes)].map(command => command.operator), "valid operator boundaries");
    const target = glyphs.filter(g => g.unicode === "H");
    assert.equal(target.length, 4);
    for (const glyph of glyphs) {
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      if (glyph.unicode === "H") assert.equal(glyph.fontSize, variant === "small" ? 12 : 24);
    }
    const shadows = display.paths.filter(path => path.fillColor);
    assert.equal(shadows.length, ["plain", "off", "reset"].includes(variant) ? 0 : 4);
    for (const [index, path] of shadows.entries()) {
      shadowContour(path, target[index]!, variant === "small" ? 0.5 : 1.1);
      const operations = display.operations!;
      assert.ok(operations.findIndex(op => op.value === path) < operations.findIndex(op => op.value === target[index]), "shadow paints before foreground");
    }
    if (variant !== "small") {
      const plain = new Uint8Array(await readFile(new URL("./fixtures/docx-table-shadow/shadow-context-next-table-plain.docx", import.meta.url)));
      assert.deepEqual(glyphs.map(geometry), (await convert(plain, route)).getPage(0).evaluateDisplayList().glyphs.map(geometry));
    }
  });
}

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
for (const route of ["command", "sync"] as const) for (const spacing of [-20, 20])
it(`preserves table shadow geometry with tracking ${spacing}, scaling, position and neighboring content (${route})`, async () => {
  const input = (shadow: boolean) => createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>Before</w:t><w:footnoteReference w:id="1"/></w:r></w:p>
      <w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p>
      <w:r><w:rPr><w:rStyle w:val="Shadow"/><w:position w:val="4"/></w:rPr><w:t>HH HH HH HH HH HH</w:t></w:r>
      <w:r><w:rPr><w:rStyle w:val="Shadow"/><w:shadow w:val="false"/></w:rPr><w:t>Reset</w:t></w:r>
      <w:r><w:t>After</w:t></w:r></w:p><w:p><w:r><w:t>Next paragraph</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>Next row</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="character" w:styleId="Shadow"><w:rPr>
      <w:rFonts w:ascii="Arial"/><w:sz w:val="48"/><w:color w:val="CC0000"/><w:w w:val="150"/><w:spacing w:val="${spacing}"/>${shadow ? "<w:shadow/>" : ""}
      </w:rPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>'),
    "word/footnotes.xml": encode(`<w:footnotes xmlns:w="${namespace}"><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/><w:t>Note</w:t></w:r></w:p></w:footnote></w:footnotes>`)
  });
  const actual = await convert(input(true), route), plain = await convert(input(false), route);
  assert.equal(actual.pageCount, plain.pageCount);
  assert.ok(actual.extractText().includes("Note"));
  const display = actual.getPage(0).evaluateDisplayList(), control = plain.getPage(0).evaluateDisplayList();
  assert.deepEqual(display.glyphs.map(geometry), control.glyphs.map(geometry));
  const target = display.glyphs.filter(g => g.unicode === "H"), shadows = display.paths.filter(p => p.fillColor && p.segments.some(segment => segment.kind === "move"));
  assert.ok(new Set(target.map(g => g.baselineY)).size > 1, "wrapped table text");
  assert.equal(shadows.length, 12, "reset and adjacent text have no shadow");
  for (const [index, path] of shadows.entries()) shadowContour(path, target[index]!, 1.1, 0);
});

for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps table shadow conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-table-shadow/shadow-context-next-table-direct.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("/Artifact")) {
      // This small fixture can stay in the page cache; explicitly exercise spill storage.
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("shadow storage failed");
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") {
      assert.ok(injected, "shadow paint was reached");
      if (failure === "none") assert.ok(opened > 0, "caller-owned anonymous storage used");
    }
    assert.equal(scratch.size, 0, "all temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
