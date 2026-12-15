import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-shaped-glyphs/reference.json" with {type: "json"};
import layout from "./fixtures/docx-shaped-glyphs/layout.json" with {type: "json"};
import {docxBidiText} from "./docx-bidi.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM glyph origins.
const source = await readFile(new URL("./fixtures/docx-shaped-glyphs/body.docx", import.meta.url));
function fixture(sample: typeof reference[number]) {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(sample.xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of reference)
if (route === "sync" || route === "file" || sample.id.includes("long-rtl") && sample.id.endsWith("12"))
it(`quantizes shaped body glyphs: ${sample.id} (${route})`, async () => {
  const painted = await convert(fixture(sample), route);
  if (sample.id.includes("arabic")) {
    // Recorded WASM paints the shaped Arabic sequence from its visual start.
    // Logical source order reverses the blend at antialiased joining edges.
    assert.deepEqual(painted.map(glyph => glyph.matrix[4]),
      painted.map(glyph => glyph.matrix[4]).sort((a, b) => a - b));
  } else {
    const logical = sample.id.includes("hebrew") ? [...sample.glyphs].sort((a, b) => b.xy[0]! - a.xy[0]!) : sample.glyphs;
    assert.equal(painted.map(glyph => glyph.unicode).join(""), logical.map(glyph => glyph.char).join(""),
      "Latin and Hebrew keep their existing logical display-list order");
  }
  const glyphs = [...painted].sort((a, b) => a.matrix[4] - b.matrix[4]);
  const expected = [...sample.glyphs].sort((a, b) => a.xy[0]! - b.xy[0]!);
  assert.equal(glyphs.length, expected.length);
  for (const [index, glyph] of glyphs.entries()) {
    const recorded = expected[index]!;
    assert.equal(glyph.unicode, recorded.char);
    assert.equal(glyph.fontName.replaceAll("-", ""), recorded.font);
    assert.equal(glyph.fontSize, recorded.size);
    const actualX = glyph.matrix[4] - glyphs[0]!.matrix[4];
    const expectedX = recorded.xy[0]! - expected[0]!.xy[0]!;
    assert.ok(Math.abs(actualX - expectedX) < 0.0001, `glyph ${index}: ${actualX}, expected ${expectedX}`);
    assert.ok(Math.abs(792 - glyph.baselineY - recorded.xy[1]!) < 0.0001);
  }
});

for (const failure of ["limit", "cancel", "storage"] as const)
it(`preserves shaped source and output on ${failure}`, async t => {
  const input = fixture(reference.find(sample => sample.id === "shaped-run-long-rtl-arabic-12")!), fs = createMemoryFuseFileSystem();
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("DejaVuSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}},
      signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1000} : {}
    });
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

for (const sample of layout) it(`preserves shaped layout widths and first X: ${sample.text}`, () => {
  const length = new TextEncoder().encode(sample.text).length;
  const paragraph = docxBidiText(sample.text, [{start: 0, length, bold: false, italic: false, size: 12, sizeCs: 12,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans"}], false, new AbortController().signal, "rtl")!;
  const line = paragraph.line(0, length);
  assert.equal(line.width, sample.width);
  assert.deepEqual(line.glyphs.map(glyph => glyph.advance), sample.advances);
  assert.equal(Math.min(...line.glyphs.map(glyph => glyph.x)), sample.firstX);
});
