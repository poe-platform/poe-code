import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-imprint/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route, tagged = false) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", tagged ? 'pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":"true"}}' : "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2), including both paint layers.
// Source: core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1, drawRelief.
for (const route of ["command", "file", "async", "sync"] as const) for (const sample of measurements)
it(`preserves engraved body paint ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-imprint/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.extractText().trim(), "Before HAMBURG After\nSecond body paragraph.", "relief must not duplicate authored text");
  const page = pdf.getPage(0), display = page.evaluateDisplayList(), glyphs = display.glyphs;
  const engraved = sample.glyphs.length === 49;
  const expectedGlyphs = engraved ? [...sample.glyphs.slice(0, 7), ...sample.glyphs.slice(14)] : sample.glyphs;
  assert.equal(glyphs.length, expectedGlyphs.length, "authored glyphs appear once");
  assert.equal(display.paths.length, engraved ? 7 : 0, "relief outlines must paint");
  for (const [i, glyph] of glyphs.entries()) {
    const expected = expectedGlyphs[i]!;
    assert.equal(glyph.fontSize, expected.size);
    assert.equal(glyph.fontName.replaceAll("-", ""), expected.font.replaceAll("-", ""));
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(c => Math.round(c * 255)), expected.color.map(c => Math.round(c * 255)));
    // Ordinary glyph positions already differ by up to 0.2pt from Writer.
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.25, `glyph ${i} x`);
    assert.ok(Math.abs(page.height - glyph.matrix[5] - expected.y) < 0.06, `glyph ${i} baseline`);
  }
  for (const [index, path] of display.paths.entries()) {
    const reference = sample.glyphs[index + 7]!;
    assert.deepEqual([path.fillColor!.r, path.fillColor!.g, path.fillColor!.b].map(c => Math.round(c * 255)), reference.color.map(c => Math.round(c * 255)));
    const foreground = glyphs[index + 7]!.outline!.segments;
    assert.equal(path.segments.length, foreground.length);
    for (const [at, segment] of path.segments.entries()) {
      const expected = foreground[at]!;
      assert.equal(segment.kind, expected.kind);
      for (const [key, value] of Object.entries(segment)) {
        if (typeof value !== "number") continue;
        const coordinate = Object.entries(expected).find(([name]) => name === key)?.[1];
        assert.equal(typeof coordinate, "number");
        const offset = key.startsWith("x") ? -0.3 : key.startsWith("y") ? 0.3 : 0;
        assert.ok(Math.abs(value - (coordinate as number) - offset) < 0.002, `relief glyph ${index} ${key}`);
      }
    }
  }
});

for (const failure of ["output limit", "cancellation", "storage"] as const) it(`keeps engraved source and output atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-imprint/direct.docx", import.meta.url)));
  const previous = new TextEncoder().encode("existing PDF");
  let painting = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("/Artifact")) {
      painting = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("relief storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, /Output byte limit exceeded/);
    assert.ok(painting, "failure occurs after relief painting starts");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
for (const route of ["command", "sync"] as const) for (const source of ["defaults", "paragraph", "character", "toggle", "reset"] as const)
it(`resolves engraved ${source} formatting without leaking to adjacent runs (${route})`, async () => {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr><w:pStyle w:val="Paragraph"/></w:pPr>
      <w:r><w:rPr>${["character", "toggle", "reset"].includes(source) ? '<w:rStyle w:val="Child"/>' : ""}${source === "reset" ? '<w:imprint w:val="false"/>' : ""}</w:rPr><w:t>H</w:t></w:r>
      <w:r><w:rPr><w:imprint w:val="off"/></w:rPr><w:t>H</w:t></w:r></w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${source === "defaults" ? '<w:imprint/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:imprint/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Paragraph">${source === "paragraph" ? '<w:basedOn w:val="Base"/>' : ""}</w:style>
      <w:style w:type="character" w:styleId="Engraved"><w:rPr><w:imprint/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Engraved"/>${source === "toggle" ? '<w:rPr><w:imprint/></w:rPr>' : ""}</w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const pdf = await convert(input, route, true), display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(pdf.extractText().trim(), "HH");
  assert.equal(display.paths.length, ["reset", "toggle"].includes(source) ? 0 : 1);
  assert.deepEqual(display.glyphs[1]!.color, {r: 0, g: 0, b: 0});
});

for (const route of ["command", "sync"] as const)
it(`preserves wrapping and scaled, spaced glyph geometry with engraving (${route})`, async () => {
  const outputs = [];
  for (const imprint of [false, true]) {
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
      `<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:w w:val="150"/><w:spacing w:val="20"/>${imprint ? '<w:imprint/>' : ""}</w:rPr><w:t>${"HH ".repeat(4)}</w:t></w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="2400" w:h="15840"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/></w:sectPr></w:body></w:document>`)});
    outputs.push(await convert(input, route));
  }
  assert.equal(outputs[0]!.extractText(), outputs[1]!.extractText());
  const plain = outputs[0]!.getPage(0).evaluateDisplayList(), engraved = outputs[1]!.getPage(0).evaluateDisplayList();
  assert.deepEqual(engraved.glyphs.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]), plain.glyphs.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]));
  assert.equal(engraved.paths.length, 2 * 4);
  const letters = engraved.glyphs.filter(g => g.unicode === "H");
  for (const [index, path] of engraved.paths.entries()) {
    const relief = path.segments[0]!, foreground = letters[index]!.outline!.segments[0]!;
    assert.ok("x" in relief && "x" in foreground);
    assert.ok(Math.abs(relief.x - foreground.x + 0.3) < 0.001, "width scaling must not scale the relief offset");
    assert.ok(Math.abs(relief.y - foreground.y - 0.3) < 0.001);
  }
  assert.ok(new Set(engraved.glyphs.map(g => g.baselineY)).size > 2, "fixture wraps");
  assert.ok(engraved.glyphs.slice(-5).every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
});

it("preserves engraving in a shaped body paragraph with bounded storage", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length); return write.call(this, position, bytes);
  });
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:imprint/><w:color w:val="000000"/><w:sz w:val="48"/></w:rPr><w:t>H</w:t></w:r></w:p></w:body></w:document>`)});
  const pdf = await convert(input, "command", true), display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(pdf.extractText().trim(), "H");
  assert.equal(display.paths.length, 1);
  assert.deepEqual(display.glyphs[0]!.color, {r: 1, g: 1, b: 1});
  const path = display.paths[0]!.segments[0]!, glyph = display.glyphs[0]!.outline!.segments[0]!;
  assert.ok("x" in path && "x" in glyph);
  assert.ok(Math.abs(path.x - glyph.x + 0.3) < 0.001);
  assert.ok(Math.abs(path.y - glyph.y - 0.3) < 0.001);
  assert.ok(largestRead <= 16384, `read ${largestRead}`);
  assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
});
