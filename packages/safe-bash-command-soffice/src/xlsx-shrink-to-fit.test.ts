import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// Apache POI, Apache-2.0: test-data/spreadsheet/ShrinkToFit.xlsx at
// 52401ba0d834014c098a60873f24022ee401df3f; SHA256
// a07b41551780d0a40755f74ea85bf21a327330e8e922504365283678e2d0038e.
const original = new Uint8Array(await readFile(new URL("./fixtures/ShrinkToFit.xlsx", import.meta.url)));
const sentence = "This text is too long for the cell and must be scaled.";
function control(width?: number, shrink = true, text = sentence): Uint8Array {
  const parts = readZipArchiveEntries(original);
  const change = (path: string, from: string, to: string) => {
    const xml = new TextDecoder().decode(parts.get(path)!);
    assert.ok(xml.includes(from));
    parts.set(path, new TextEncoder().encode(xml.replace(from, to)));
  };
  if (!shrink) change("xl/styles.xml", 'shrinkToFit="true"', 'shrinkToFit="false"');
  if (width !== undefined) change("xl/worksheets/sheet1.xml", "<sheetData>", `<cols><col min="1" max="1" width="${width}" customWidth="1"/></cols><sheetData>`);
  if (text !== sentence) change("xl/sharedStrings.xml", sentence, text);
  return createStoredZipArchive(Object.fromEntries(parts));
}

async function convert(input: Uint8Array, route: string) {
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
  let output: Uint8Array;
  if (route === "retained") {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    output = await readFuseFile(fs, "/out/input.pdf");
    assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
  } else {
    const files = new Map([["/input.xlsx", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    output = files.get("/out/input.pdf")!;
    assert.deepEqual(files.get("/input.xlsx"), input);
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1, "blank sheets remain omitted");
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.ok(glyphs.length);
  const sizes = [...new Set(glyphs.map(glyph => glyph.fontSize))];
  assert.equal(sizes.length, 1);
  return { pdf, size: sizes[0]!, width: Math.max(...glyphs.map(glyph => glyph.bbox[2])) - Math.min(...glyphs.map(glyph => glyph.bbox[0])) };
}

for (const route of ["buffered", "retained"]) {
  it(`fits the pinned XLSX text to A1, preserving normal-size controls (${route})`, async () => {
    const small = await convert(original, route);
    const disabled = await convert(control(undefined, false), route);
    const wider = await convert(control(16), route);
    const wide = await convert(control(60), route);
    for (const result of [small, disabled, wider, wide]) assert.equal(result.pdf.extractText().trim(), sentence);
    // The 51.85pt column reserves Calc's 1pt margin on each side.
    assert.ok(small.width <= 49.86, `A1 text width: ${small.width}`);
    assert.ok(small.size < 3, `A1 font size: ${small.size}`);
    assert.ok(wider.size > small.size && wider.size < 11);
    assert.ok(wider.width > small.width && wider.width <= 95.61);
    assert.equal(disabled.size, 11);
    assert.equal(wide.size, 11);
    assert.equal(disabled.width, wide.width);
  });

  it(`uses shaped glyph widths rather than text length (${route})`, async () => {
    const thin = await convert(control(undefined, true, "i".repeat(20)), route);
    const broad = await convert(control(undefined, true, "W".repeat(20)), route);
    assert.ok(thin.size > broad.size * 2);
    for (const [result, text] of [[thin, "i".repeat(20)], [broad, "W".repeat(20)]] as const) {
      assert.ok(result.width <= 49.86);
      assert.equal(result.pdf.extractText().trim(), text);
    }
  });
}

it("keeps buffered and retained shrink-to-fit pages identical", async () => {
  for (const input of [original, control(undefined, false), control(60)]) {
    const buffered = await convert(input, "buffered"), retained = await convert(input, "retained");
    assert.deepEqual(buffered.pdf.renderPageToPng(0), retained.pdf.renderPageToPng(0));
  }
});
