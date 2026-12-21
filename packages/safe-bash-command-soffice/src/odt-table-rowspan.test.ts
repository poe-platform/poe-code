import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0 keeps R2C2 directly below R1C2.
it("keeps the recorded vertical merge's second-row cell in column two", async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-table-layout-merge-vertical.odt", import.meta.url))));
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "R1C1R1C2R2C2After");
  const origins = display.glyphs.filter(glyph => glyph.unicode === "R");
  assert.equal(origins[2]!.matrix[4], origins[1]!.matrix[4]);
  assert.equal(origins[1]!.matrix[4] - origins[0]!.matrix[4], 144);
  assert.ok(origins[2]!.baselineY < origins[1]!.baselineY);
});

it("keeps the recorded horizontal merge control", async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-table-layout-merge-horizontal.odt", import.meta.url))));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "R1C1R2C1R2C2After");
  const origins = glyphs.filter(glyph => glyph.unicode === "R");
  assert.equal(origins[0]!.matrix[4], origins[1]!.matrix[4]);
  assert.equal(origins[2]!.matrix[4] - origins[1]!.matrix[4], 144);
});

function merged(rows: number, columns = 1, content = "Merged") {
  const cell = (text: string, attributes = "") => `<table:table-cell table:style-name="Cell" ${attributes}><text:p>${text}</text:p></table:table-cell>`;
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:table="table" xmlns:text="text" xmlns:fo="fo">
    <office:automatic-styles>
      <style:style style:name="Column" style:family="table-column"><style:table-column-properties style:column-width="72pt"/></style:style>
      <style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:padding="6pt" fo:border="1pt solid #000000" fo:background-color="#ffff00"/></style:style>
      <style:style style:name="Row" style:family="table-row"><style:table-row-properties style:min-row-height="30pt"/></style:style>
    </office:automatic-styles><office:body><office:text><table:table>
      <table:table-column table:style-name="Column" table:number-columns-repeated="${columns + 2}"/>
      ${Array.from({length: rows}, (_, row) => `<table:table-row table:style-name="Row">${cell(`L${row}`)}${row ? '<table:covered-table-cell/>'.repeat(columns) : cell(content, `table:number-rows-spanned="${rows}" table:number-columns-spanned="${columns}"`) + '<table:covered-table-cell/>'.repeat(columns - 1)}${cell(`R${row}`)}</table:table-row>`).join("")}
      <table:table-row>${Array.from({length: columns + 2}, (_, column) => cell(`B${column}`)).join("")}</table:table-row>
    </table:table><text:p>After</text:p></office:text></office:body></office:document-content>`)});
}

for (const columns of [1, 2]) it(`retains a three-row merge across ${columns} columns, its fill and outer borders`, async () => {
  const pdf = await convert(merged(3, columns));
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList(), glyphs = display.glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `L0MergedR0L1R1L2R2${Array.from({length: columns + 2}, (_, i) => `B${i}`).join("")}After`);
  const left = glyphs.filter(glyph => glyph.unicode === "L"), right = glyphs.filter(glyph => glyph.unicode === "R");
  assert.deepEqual(left.map(glyph => glyph.matrix[4]), Array(3).fill(left[0]!.matrix[4]));
  assert.deepEqual(right.map(glyph => glyph.matrix[4]), Array(3).fill(right[0]!.matrix[4]));
  assert.ok(Math.abs(right[0]!.matrix[4] - left[0]!.matrix[4] - (columns + 1) * 72) < 0.001);
  assert.equal(left[0]!.baselineY - left[2]!.baselineY, 60);
  const fills = display.paths.filter(path => path.fillColor).flatMap(path => path.segments).filter(segment => segment.kind === "rect");
  const mergedFill = fills.find(rect => rect.height === 90 && rect.width === columns * 72);
  assert.ok(mergedFill, "merged fill covers all three row heights");
  const horizontal = display.paths.filter(path => path.strokeColor).flatMap(path => {
    const [start, end] = path.segments;
    return start?.kind === "move" && end?.kind === "line" && start.y === end.y ? [{x1: start.x, x2: end.x, y: start.y}] : [];
  });
  for (const y of [mergedFill.y + 30, mergedFill.y + 60]) {
    const lines = horizontal.filter(line => Math.abs(line.y - y) < 0.6);
    assert.equal(lines.length, 4, "each adjacent cell paints its own inset edge without crossing the merge");
    assert.ok(lines.every(line => line.x2 < mergedFill.x + 1 || line.x1 > mergedFill.x + mergedFill.width - 1));
  }
  assert.ok(horizontal.some(line => Math.abs(line.y - mergedFill.y - 0.55) < 0.001
    && line.x1 === mergedFill.x && Math.abs(line.x2 - mergedFill.x - mergedFill.width + 0.05) < 0.001));
});

it("fits wrapped merged content in the combined rows without inflating the first row", async () => {
  const display = (await convert(merged(3, 1, "One<text:line-break/>Two<text:line-break/>Three<text:line-break/>Four"))).getPage(0).evaluateDisplayList();
  const left = display.glyphs.filter(glyph => glyph.unicode === "L");
  assert.equal(left[0]!.baselineY - left[1]!.baselineY, 30);
  const frame = display.paths.flatMap(path => path.fillColor ? path.segments : []).find(segment => segment.kind === "rect" && segment.height === 90);
  assert.ok(frame?.kind === "rect");
  const first = display.glyphs.find(glyph => glyph.unicode === "O")!, last = display.glyphs.find(glyph => glyph.unicode === "F")!;
  assert.ok(first.bbox[3] < frame.y + frame.height && last.bbox[1] > frame.y);
});

it("moves a three-row merged cell to the next page when it cannot fit below preceding text", async () => {
  const entries = Object.fromEntries(readZipArchiveEntries(merged(3)));
  entries["content.xml"] = new TextEncoder().encode(new TextDecoder().decode(entries["content.xml"]).replace("<office:text>", `<office:text>${"<text:p>Before</text:p>".repeat(47)}`));
  const pdf = await convert(createStoredZipArchive(entries));
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "Before".repeat(47));
  const display = pdf.getPage(1).evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "L0MergedR0L1R1L2R2B0B1B2After");
  assert.ok(display.paths.flatMap(path => path.segments).some(segment => segment.kind === "rect" && segment.height === 90));
});

it("grows the combined rows for tall merged content without clipping or repeating it", async () => {
  const display = (await convert(merged(3, 1, Array(9).fill("Word").join("<text:line-break/>")))).getPage(0).evaluateDisplayList();
  const words = display.glyphs.filter(glyph => glyph.unicode === "W");
  assert.equal(words.length, 9);
  const frame = display.paths.flatMap(path => path.fillColor ? path.segments : []).find(segment => segment.kind === "rect" && segment.height > 90);
  assert.ok(frame?.kind === "rect");
  assert.ok(words.every(word => word.bbox[1] > frame.y && word.bbox[3] < frame.y + frame.height));
  const left = display.glyphs.filter(glyph => glyph.unicode === "L");
  assert.equal(left[0]!.baselineY - left[2]!.baselineY, 60);
});

for (const mode of ["budget", "cancel"] as const) it(`preserves source and existing PDF on merged-table ${mode}`, async () => {
  const input = merged(3, 2), previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }), mode === "budget" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
