import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-body-tracking-layout/reference.json" with {type: "json"};

// Marker deltas and relative glyph origins recorded from
// @matbee/libreoffice-converter 2.7.2 WASM. The independent page-origin
// offset is excluded; zero spacing retains the existing 600-unit advances.
const source = await readFile(new URL("./fixtures/docx-body-tracking-layout/body.docx", import.meta.url));
function fixture(size: number, count: number, tracking: number) {
  const entries = readZipArchiveEntries(source);
  const xml = new TextDecoder().decode(entries.get("word/document.xml"))
    .replace('<w:spacing w:val="-20"/>', `<w:spacing w:val="${tracking}"/>`)
    .replace('<w:sz w:val="48"/>', `<w:sz w:val="${size * 2}"/>`)
    .replace("H".repeat(36), "H".repeat(count));
  entries.set("word/document.xml", new TextEncoder().encode(xml));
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

for (const route of ["command", "sync", "file", "async"] as const)
for (const size of route === "command" || route === "sync" ? [12, 18, 24] : [24])
for (const count of route === "command" || route === "sync" ? [4, 12, 36] : [36])
it(`positions body glyphs and the following run from tracking advances: ${size}pt, ${count} glyphs (${route})`, async () => {
  const control = await convert(fixture(size, count, 0), route);
  const zero = reference.find(sample => sample.size === size && sample.count === count && sample.tracking === 0)!;
  assert.equal(control.map(glyph => glyph.unicode).join(""), `${"H".repeat(count)}X`);
  for (const [index, glyph] of control.entries())
    assert.ok(Math.abs(glyph.matrix[4] - (90.1 + (index < count ? zero.relativeOrigins[index]! : size * 0.6 * count))) < 0.001, "unchanged zero-spacing origin");
  for (const tracking of [-20, 20]) {
    const glyphs = await convert(fixture(size, count, tracking), route);
    const sample = reference.find(sample => sample.size === size && sample.count === count && sample.tracking === tracking)!;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `${"H".repeat(count)}X`);
    for (const [index, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName, control[index]!.fontName);
      assert.equal(glyph.fontSize, index === count ? 12 : size);
      assert.deepEqual(glyph.color, control[index]!.color);
      assert.equal(glyph.baselineY, control[index]!.baselineY);
      assert.ok(Math.abs(792 - glyph.baselineY - sample.baseline) < 0.001);
      if (index < count) assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - sample.relativeOrigins[index]!) < 0.001,
        `${tracking} twips, glyph ${index}: ${glyph.matrix[4] - glyphs[0]!.matrix[4]}, expected ${sample.relativeOrigins[index]}`);
    }
    const advance = glyphs.at(-1)!.matrix[4] - control.at(-1)!.matrix[4];
    assert.ok(Math.abs(advance - sample.markerAdvance) < 0.001, `${tracking} twips: marker advance ${advance}, expected ${sample.markerAdvance}`);
  }
});

for (const route of ["command", "sync"] as const)
it(`continues glyph quantization across matching XML run boundaries (${route})`, async () => {
  const entries = readZipArchiveEntries(fixture(24, 36, -20));
  const xml = new TextDecoder().decode(entries.get("word/document.xml"));
  const properties = xml.slice(xml.indexOf("<w:rPr>"), xml.indexOf("</w:rPr>") + "</w:rPr>".length);
  entries.set("word/document.xml", new TextEncoder().encode(xml.replace("H".repeat(36),
    `${"H".repeat(13)}</w:t></w:r><w:r>${properties}<w:t>${"H".repeat(23)}`)));
  const glyphs = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  const control = await convert(fixture(24, 36, -20), route);
  assert.deepEqual(glyphs, control);
});
