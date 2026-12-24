import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-background-position/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route = "command") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  const output = {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: output})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: output});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "async" || route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. No reference runtime in tests.
// Sync and file cover both renderers; shared wrappers retain body and note controls.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements)
if (route === "sync" || route === "file" || sample.name === "position-background-body-highlight-8" || sample.name === "position-background-endnote-shading--8")
it(`preserves positioned backgrounds: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-background-position/${sample.name}.docx`, import.meta.url)));
  const page = await convert(input, route);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.text);
  page.glyphs.forEach((glyph, index) => {
    const expected = sample.glyphs[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected[0]!) < 0.15, `glyph ${index} x`);
    assert.ok(Math.abs(glyph.baselineY - expected[1]!) < 0.001, `glyph ${index} baseline`);
    assert.equal(glyph.fontSize, expected[2]);
  });
  const rects = page.paths.filter(p => p.fillColor?.r === 1 && p.fillColor.g === 1 && p.fillColor.b === 0)
    .flatMap(p => p.segments.flatMap(s => s.kind === "rect" ? [s] : [])).sort((a, b) => a.x - b.x);
  assert.equal(rects.length, 1, "one fill for a continuous styled background, including spaces");
  const [left, bottom, width, height] = sample.bounds[0]!;
  let right = rects[0]!.x;
  // PDF1 rounds the reference edges to tenths; allow one twip per edge.
  for (const rect of rects) {
    assert.ok(Math.abs(rect.x - right) < 0.001, "continuous background across spaces");
    assert.ok(Math.abs(rect.y - bottom!) < 0.06, `bottom ${rect.y}, expected ${bottom}`);
    assert.ok(Math.abs(rect.height - height!) < 0.06, `height ${rect.height}, expected ${height}`);
    right = rect.x + rect.width;
  }
  assert.ok(Math.abs(rects[0]!.x - left!) < 0.15);
  assert.ok(Math.abs(right - rects[0]!.x - width!) < 0.06);
});

function positioned(position: number, background = true) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/><w:position w:val="${position}"/>${background ? '<w:highlight w:val="yellow"/>' : ""}</w:rPr><w:t>${"HH HH ".repeat(20)}</w:t></w:r></w:p></w:body></w:document>`)});
}

for (const route of ["command", "sync"] as const)
for (const position of [-6, 6])
it(`18pt positioned text retains wrapped glyphs and full backgrounds (${route}, ${position})`, async () => {
  const page = await convert(positioned(position), route), plain = await convert(positioned(position, false), route);
  const geometry = (display: typeof page) => display.glyphs.map(g => [g.unicode, g.fontName, g.fontSize,
    g.matrix.map(value => Number(value.toFixed(9))), Number(g.advanceWidth.toFixed(9))]);
  assert.deepEqual(geometry(page), geometry(plain), "background does not move or resize glyphs");
  assert.ok(new Set(page.glyphs.map(g => g.baselineY)).size > 1);
  const rects = page.paths.flatMap(p => p.segments.flatMap(s => s.kind === "rect" ? [s] : []));
  assert.equal(rects.length, new Set(page.glyphs.map(g => g.baselineY)).size, "one background per wrapped line, including its retained space");
  // Arial 18: 20.7pt original portion + 3.5pt explicit displacement,
  // minus the inclusive rectangle's final twip.
  for (const rect of rects) assert.ok(Math.abs(rect.height - 24.15) < 0.001);
});

for (const route of ["command", "sync"] as const)
for (const properties of ["", '<w:spacing w:val="40"/><w:w w:val="80"/>', '<w:vertAlign w:val="superscript"/>'])
it(`keeps background and style changes separate without moving glyphs (${route}, ${properties || "ordinary"})`, async () => {
  // Keep formatting boundaries in the unshaded control too: each new portion
  // starts at the full layout advance, independent of its PDF glyph rounding.
  const runs = [
    {text: "HH  HH", color: "FFFF00", style: ""},
    {text: " JJ JJ", color: "00FFFF", style: "<w:i/>"},
    {text: " BB BB", color: "FFFF00", style: "<w:b/>"},
    {text: " CC CC", color: "FFFF00", style: "<w:i/>"},
    {text: " plain", color: "", style: ""},
    {text: " YY YY", color: "FFFF00", style: "<w:i/>"}
  ];
  const document = (background: boolean) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${runs.map(run =>
      `<w:r><w:rPr><w:rFonts w:ascii="Arial"/>${properties}${run.style}${background && run.color ? `<w:shd w:fill="${run.color}"/>` : ""}</w:rPr><w:t xml:space="preserve">${run.text}</w:t></w:r>`).join("")}</w:p></w:body></w:document>`)});
  const page = await convert(document(true), route), plain = await convert(document(false), route);
  assert.equal(page.glyphs.length, plain.glyphs.length);
  page.glyphs.forEach((glyph, index) => {
    const control = plain.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color], [control.unicode, control.fontName, control.fontSize, control.color]);
    [...glyph.matrix, glyph.advanceWidth].forEach((value, coordinate) =>
      assert.ok(Math.abs(value - [...control.matrix, control.advanceWidth][coordinate]!) < 1e-7, "unchanged glyph geometry"));
  });
  const fills = page.paths.filter(path => path.fillColor && path.segments.some(s => s.kind === "rect"));
  assert.equal(fills.length, 5);
  assert.deepEqual(fills.map(p => [p.fillColor!.r, p.fillColor!.g, p.fillColor!.b]), [[1, 1, 0], [0, 1, 1], [1, 1, 0], [1, 1, 0], [1, 1, 0]]);
  let offset = 0, fill = 0;
  for (const run of runs) {
    if (run.color) {
      const rect = fills[fill++]!.segments.find(s => s.kind === "rect")!;
      assert.equal(rect.kind, "rect");
      if (rect.kind === "rect") {
        const origin = page.glyphs[offset]!.matrix[4] - 0.1;
        const unsnapped = properties.includes("vertAlign");
        const left = unsnapped ? origin : Math.ceil(Math.round(origin * 20) / 2) / 10;
        assert.ok(Math.abs(rect.x - left) < 1e-7);
        const next = page.glyphs[offset + run.text.length];
        if (next) {
          const width = next.matrix[4] - 0.1 - origin;
          const right = unsnapped ? origin + width : (Math.floor((Math.round(origin * 20) + Math.round(width * 20) - 1) / 2) * 2 + 1) / 20;
          assert.ok(Math.abs(rect.x + rect.width - right) < 1e-7, "background stops at the style portion's paint-grid edge");
        }
      }
    }
    offset += run.text.length;
  }
});

it("does not join backgrounds across tabs or explicit line breaks", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="1440"/></w:tabs></w:pPr><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>HH HH</w:t><w:tab/><w:t>HH HH</w:t><w:br/><w:t>HH HH</w:t></w:r></w:p></w:body></w:document>')});
  const page = await convert(input);
  const rects = page.paths.flatMap(path => path.segments.flatMap(s => s.kind === "rect" ? [s] : []));
  assert.equal(rects.length, 3);
  assert.equal(rects[0]!.y, rects[1]!.y);
  assert.ok(rects[0]!.x + rects[0]!.width < rects[1]!.x);
  assert.ok(rects[2]!.y < rects[1]!.y);
});

for (const failure of ["none", "limit", "cancel", "storage"] as const)
it(`positioned backgrounds preserve bounded storage and atomic output (${failure})`, async t => {
  const input = positioned(-6), fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF");
  const controller = new AbortController(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0, injected = false;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("1 1 0 rg")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("background storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
      limits: failure === "limit" ? {maxOutputBytes: 1000} : {}});
    if (failure === "cancel") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "limit") await assert.rejects(operation, /limit/i);
    else assert.equal((await operation).exitCode, failure === "storage" ? 1 : 0);
    assert.ok(injected, "reaches background publication");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
