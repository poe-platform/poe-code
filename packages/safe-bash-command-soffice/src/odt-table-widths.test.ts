import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0: a 4in table separates the text
// origins by 144pt for 2in/2in columns and 72pt for 1in/3in columns.
for (const [name, separation] of [["plain", 144], ["columns", 72]] as const)
it(`preserves the recorded ODT ${name} column widths in PDF`, async () => {
  const display = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-table-layout-${name}.odt`, import.meta.url))));
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "R1C1R1C2R2C1R2C2After");
  const origins = display.glyphs.filter(glyph => glyph.unicode === "R");
  for (const row of [0, 2]) assert.ok(Math.abs(origins[row + 1]!.matrix[4] - origins[row]!.matrix[4] - separation) < 0.001);
});

for (const widths of [[72, 216], [144, 144], [72, 144, 72]]) it(`preserves padding and a horizontal merge across ${widths.join("/")}pt columns`, async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:table="table" xmlns:text="text" xmlns:fo="fo">
    <office:automatic-styles>
      <style:style style:name="Table" style:family="table"><style:table-properties style:width="4in"/></style:style>
      ${widths.map((width, index) => `<style:style style:name="Column${index}" style:family="table-column"><style:table-column-properties style:column-width="${width}pt"/></style:style>`).join("")}
      <style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:padding="9pt" fo:background-color="#ff0000"/></style:style>
    </office:automatic-styles><office:body><office:text><table:table table:style-name="Table">
      ${widths.map((_, index) => `<table:table-column table:style-name="Column${index}"/>`).join("")}
      <table:table-row><table:table-cell table:style-name="Cell" table:number-columns-spanned="2"><text:p>MMMM MMMM MMMM MMMM MMMM</text:p></table:table-cell><table:covered-table-cell/>${widths.length === 3 ? '<table:table-cell table:style-name="Cell"><text:p>Z</text:p></table:table-cell>' : ""}</table:table-row>
      <table:table-row>${widths.map((_, index) => `<table:table-cell table:style-name="Cell"><text:p>${"ABC"[index]}</text:p></table:table-cell>`).join("")}</table:table-row>
    </table:table><text:p>After</text:p></office:text></office:body></office:document-content>`)});
  const display = await convert(input);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").split(" ").join(""), `MMMMMMMMMMMMMMMMMMMM${widths.length === 3 ? "ZABC" : "AB"}After`);
  const merged = display.glyphs.filter(glyph => glyph.unicode === "M");
  assert.equal(new Set(merged.map(glyph => glyph.baselineY)).size, 1, "merged text uses the complete table width");
  const left = display.glyphs.find(glyph => glyph.unicode === "A")!, right = display.glyphs.find(glyph => glyph.unicode === "B")!;
  assert.equal(right.matrix[4] - left.matrix[4], widths[0]);
  assert.equal(merged[0]!.matrix[4], left.matrix[4]);
  const fills = display.paths.filter(path => path.fillColor).flatMap(path => path.segments).filter(segment => segment.kind === "rect");
  // Glyph paint adds 0.1pt without moving the padded cell box.
  assert.ok(Math.abs(left.matrix[4] - fills[0]!.x - 9.1) < 0.001);
  assert.deepEqual(fills.map(frame => frame.width), [widths[0]! + widths[1]!, ...widths.slice(2), ...widths]);
  if (widths.length === 3) {
    const adjacent = display.glyphs.find(glyph => glyph.unicode === "Z")!, below = display.glyphs.find(glyph => glyph.unicode === "C")!;
    assert.equal(adjacent.matrix[4], below.matrix[4]);
    assert.ok(Math.abs(adjacent.matrix[4] - merged[0]!.matrix[4] - widths[0]! - widths[1]!) < 0.001);
  }
});
