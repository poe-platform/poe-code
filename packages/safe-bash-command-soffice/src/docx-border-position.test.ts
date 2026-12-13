import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-border-position/metrics.json" with {type: "json"};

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

// Recorded LibreOffice WASM 24.8.8, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1; no reference runtime in tests.
for (const route of ["command", "async", "sync"] as const)
for (const sample of measurements)
if (route !== "async" || sample.name === "dashed-border-compose-single-positionup" || sample.name === "dashed-border-compose-dashed-positiondown")
it(`composes body border and position: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-border-position/${sample.name}.docx`, import.meta.url)));
  const page = await convert(input, route);
  const glyphs = page.glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g.char).join(""));
  glyphs.forEach((glyph, index) => {
    const expected = sample.glyphs[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected.origin[0]!) < 0.15, `glyph ${index} x`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.origin[1]!) < 0.06,
      `glyph ${index} baseline: ${792 - glyph.baselineY} vs ${expected.origin[1]}`);
    assert.equal(glyph.fontSize, expected.size);
  });
  assert.equal(page.paths.length, sample.paths.length);
  page.paths.forEach((path, index) => {
    assert.equal(path.strokeWidth, 0.5);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
    assert.deepEqual(path.dashArray ?? [], sample.name.includes("-dashed-") ? [8, 2.5] : []);
    const points = path.segments.flatMap(s => "x" in s ? [[s.x, 792 - s.y]] : []);
    const expected = sample.paths[index]!.items[0]!.slice(1) as number[][];
    assert.equal(points.length, expected.length);
    points.forEach((point, end) => point.forEach((value, axis) =>
      assert.ok(Math.abs(value - expected[end]![axis]!) < 0.15, `border ${index} endpoint ${end} axis ${axis}: ${value} vs ${expected[end]![axis]}`)));
  });
});

function positioned(position: number) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/><w:position w:val="${position}"/><w:bdr w:val="single" w:sz="4" w:space="3" w:color="0000FF"/></w:rPr><w:t>HH HH</w:t></w:r></w:p></w:body></w:document>`)});
}
for (const position of [-6, 6])
it(`18pt border includes explicit displacement ${position}`, async () => {
  const page = await convert(positioned(position));
  const ys = page.paths.flatMap(p => p.segments.flatMap(s => "y" in s ? [s.y] : []));
  // Arial 18pt: 20.7pt original band + 3.5pt displacement + 7pt clearance.
  assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - 31.2) < 0.06);
});

for (const failure of ["none", "limit", "cancel", "storage"] as const)
it(`positioned borders preserve bounded storage and atomic output (${failure})`, async t => {
  const input = positioned(-6), fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF");
  const controller = new AbortController(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0, injected = false;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0 0 1 RG")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("border storage failed");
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
    assert.ok(injected, "reaches border publication");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
