import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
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
  return {text: glyph.unicode, matrix: glyph.matrix.map(value => Math.round(value * 1e6) / 1e6), size: glyph.fontSize, font: glyph.fontName, color: glyph.color, width: Math.round(glyph.advanceWidth * 1e6) / 1e6};
}
// Recorded LibreOffice WASM 24.8.8.0, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: Arial double-strike centers
// are 7.1/4.7pt above baseline at 24pt, 3.5/2.2pt at 12pt.
for (const route of ["command", "async", "sync"] as const)
for (const variant of ["plain", "direct", "off", "inherited", "reset", "small", "single"]) {
  it(`preserves table double strike ${variant} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-double-strike/double-strike-context-next-table-${variant}.docx`, import.meta.url)));
    const pdf = await convert(input, route), display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before HH HH AfterSecond body paragraph.");
    const target = display.glyphs.slice(7, 12);
    assert.equal(target.map(g => g.unicode).join(""), "HH HH");
    const count = ["plain", "off", "reset"].includes(variant) ? 0 : variant === "single" ? 1 : 2;
    assert.equal(display.paths.length, count);
    for (const glyph of target) {
      assert.equal(glyph.fontSize, variant === "small" ? 12 : 24);
      for (const [index, path] of display.paths.entries()) {
        const start = path.segments[0]!, end = path.segments[1]!;
        assert.ok("x" in start && "y" in start && "x" in end);
        assert.ok(Math.abs(start.x - target[0]!.matrix[4]) < 1e-9, "strike starts at the painted text origin");
        assert.ok(start.x <= glyph.matrix[4] + 0.001 && end.x >= glyph.matrix[4] + glyph.advanceWidth - 0.001, "full run coverage including spaces");
        if (count === 2) {
          assert.equal(path.strokeWidth, variant === "small" ? 0.4 : 0.8);
          assert.ok(Math.abs(start.y - glyph.baselineY - (variant === "small" ? [3.5, 2.2] : [7.1, 4.7])[index]!) < 0.001);
        }
        assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      }
    }
    if (variant !== "small") {
      const plain = new Uint8Array(await readFile(new URL("./fixtures/docx-table-double-strike/double-strike-context-next-table-plain.docx", import.meta.url)));
      assert.deepEqual(display.glyphs.map(geometry), (await convert(plain, route)).getPage(0).evaluateDisplayList().glyphs.map(geometry));
    }
  });
}

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
for (const route of ["command", "sync"] as const)
for (const [family, offsets, width] of [["Courier New", [6.7, 3.4], 1.1], ["Cambria", [7.3, 3.4], 1.3]] as const)
it(`preserves selected-face strikes, wrapping, position and adjacent runs (${family}, ${route})`, async () => {
  const input = (strike: boolean) => createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body>
      <w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p>
      <w:r><w:rPr><w:rStyle w:val="Strike"/><w:position w:val="4"/></w:rPr><w:t>HH HH HH HH HH HH</w:t></w:r>
      <w:r><w:rPr><w:rStyle w:val="Strike"/><w:dstrike w:val="false"/></w:rPr><w:t>Reset</w:t></w:r>
      <w:r><w:t>After</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      <w:p><w:r><w:t>Body</w:t><w:footnoteReference w:id="1"/></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="character" w:styleId="Strike"><w:name w:val="Strike"/><w:rPr>
      <w:rFonts w:ascii="${family}"/><w:sz w:val="48"/>${family === "Cambria" ? "<w:b/>" : ""}<w:color w:val="FF0000"/><w:w w:val="150"/>
      ${strike ? "<w:dstrike/>" : ""}</w:rPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>'),
    "word/footnotes.xml": encode(`<w:footnotes xmlns:w="${namespace}"><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/><w:t>Note</w:t></w:r></w:p></w:footnote></w:footnotes>`)
  });
  const pdf = await convert(input(true), route), plain = await convert(input(false), route);
  const display = pdf.getPage(0).evaluateDisplayList(), control = plain.getPage(0).evaluateDisplayList();
  assert.deepEqual(display.glyphs.map(geometry), control.glyphs.map(geometry));
  assert.ok(pdf.extractText().includes("Note"));
  const target = display.glyphs.filter(g => g.unicode === "H");
  assert.ok(new Set(target.map(g => g.baselineY)).size > 1, "wrapped table text");
  const strokes = display.paths.filter(p => p.strokeColor?.r === 1);
  assert.equal(strokes.length, new Set(target.map(g => g.baselineY)).size * 2, "only the wrapped target runs are decorated");
  assert.deepEqual(display.paths.filter(p => p.strokeColor?.r !== 1), control.paths, "note separator is unchanged");
  // Native 24.8.8 scaled spans include fitting trailing wrap blanks.
  const widths = family === "Courier New" ? [108, 108, 64.8, 43.2] : [59.9, 59.9, 59.9, 59.9, 59.9, 51.9];
  for (const [index, path] of strokes.entries()) {
    const start = path.segments[0]!, end = path.segments[1]!;
    assert.ok("x" in start && "x" in end);
    assert.ok(Math.abs(start.x - 77.5) < 1e-9, "native scaled strike origin");
    assert.ok(Math.abs(end.x - start.x - widths[Math.floor(index / 2)]!) < 1e-9, "native scaled strike extent");
  }
  for (const glyph of target) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const paths = strokes.filter(path => {
      const start = path.segments[0]!, end = path.segments[1]!;
      return "x" in start && "y" in start && "x" in end && start.x <= middle && end.x >= middle && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
    });
    assert.equal(paths.length, 2);
    for (const [index, path] of paths.entries()) {
      const start = path.segments[0]!;
      assert.ok("y" in start);
      assert.ok(Math.abs(start.y - glyph.baselineY - offsets[index]!) < 0.001);
      assert.equal(path.strokeWidth, width);
    }
  }
});

for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps table double-strike conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-table-double-strike/double-strike-context-next-table-direct.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.8 w")) {
      // Force spill storage even when this small fixture fits in the page cache.
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("double-strike storage failed");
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
      assert.ok(injected, "double-strike paint was reached");
      assert.ok(opened > 0, "caller-owned anonymous storage used");
    }
    assert.equal(scratch.size, 0, "all temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
