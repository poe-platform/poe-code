import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-footnote-background-position/metrics.json" with {type: "json"};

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
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(value => route === "command" || route === "sync" || value.name.endsWith("highlight--8")))
it(`preserves positioned backgrounds: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-footnote-background-position/${sample.name}.docx`, import.meta.url)));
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
  assert.ok(rects.length);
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
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>`,
    "word/footnotes.xml": `<w:footnotes xmlns:w="${w}"><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/><w:position w:val="${position}"/>${background ? '<w:highlight w:val="yellow"/>' : ""}</w:rPr><w:t>${"HH HH ".repeat(20)}</w:t></w:r></w:p></w:footnote></w:footnotes>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

for (const route of ["command", "sync"] as const)
for (const position of [-6, 6])
it(`18pt positioned text retains wrapped glyphs and full backgrounds (${route}, ${position})`, async () => {
  const page = await convert(positioned(position), route), plain = await convert(positioned(position, false), route);
  const geometry = (display: typeof page) => display.glyphs.map(g => [g.unicode, g.fontName, g.fontSize,
    g.matrix.map(value => Number(value.toFixed(9))), Number(g.advanceWidth.toFixed(9))]);
  assert.deepEqual(geometry(page), geometry(plain), "background does not move or resize glyphs");
  const baselines = [...new Set(page.glyphs.filter(g => g.unicode === "H").map(g => +g.baselineY.toFixed(6)))].sort((a, b) => a - b);
  assert.deepEqual(baselines, position < 0 ? [75.8, 100, 124.2] : [79.3, 103.5, 127.7], "recorded native positioned line baselines");
  const rects = page.paths.filter(p => p.fillColor?.r === 1 && p.fillColor.g === 1 && p.fillColor.b === 0).flatMap(p => p.segments.flatMap(s => s.kind === "rect" ? [s] : []));
  assert.ok(rects.length);
  // Arial 18: 20.7pt original portion + 3.5pt explicit displacement,
  // minus the inclusive rectangle's final twip.
  for (const rect of rects) assert.ok(Math.abs(rect.height - 24.15) < 0.001);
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
