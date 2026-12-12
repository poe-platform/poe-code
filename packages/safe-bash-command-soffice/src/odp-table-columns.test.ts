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
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odp"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0: the supplied 4in table has
// A1/B1 separations of 144pt (2in/2in) and 72pt (1in/3in).
for (const [name, separation] of [["plain", 144], ["columns", 72]] as const)
it(`preserves the recorded ODP table ${name} column widths`, async () => {
  const display = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-table-columns/odp-table-${name}.odp`, import.meta.url))));
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "A1B1A2B2");
  const left = display.glyphs.filter(glyph => glyph.unicode === "A"), right = display.glyphs.filter(glyph => glyph.unicode === "B");
  for (let row = 0; row < 2; row++) assert.ok(Math.abs(right[row]!.matrix[4] - left[row]!.matrix[4] - separation) < 0.001);
  const rectangles = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
  assert.ok(rectangles.length > 0);
  assert.ok(rectangles.every(rectangle => rectangle.width === 288));
});

it("scopes frame widths to each table and resolves inherited column styles", async () => {
  const table = '<table:table><table:table-column table:style-name="Child"/><table:table-column table:style-name="Wide"/><table:table-row><table:table-cell><text:p>A</text:p></table:table-cell><table:table-cell><text:p>B</text:p></table:table-cell></table:table-row></table:table>';
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:table="table" xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg"';
  const display = await convert(createStoredZipArchive({
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Base" style:family="table-column"><style:table-column-properties style:column-width="72pt"/></style:style><style:style style:name="Wide" style:family="table-column"><style:table-column-properties style:column-width="216pt"/></style:style></office:styles></office:document-styles>`),
    "content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Child" style:family="table-column" style:parent-style-name="Base"/></office:automatic-styles><office:body><office:presentation><draw:page>${[288, 384].map(width => `<draw:frame svg:width="${width}pt" svg:height="100pt">${table}</draw:frame>`).join("")}${table}</draw:page></office:presentation></office:body></office:document-content>`)
  }));
  const rectangles = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
  assert.deepEqual(rectangles.map(rectangle => rectangle.width), [288, 384, 288]);
  const left = display.glyphs.filter(glyph => glyph.unicode === "A"), right = display.glyphs.filter(glyph => glyph.unicode === "B");
  assert.equal(left.length, 3);
  for (const [row, separation] of [72, 96, 72].entries()) assert.ok(Math.abs(right[row]!.matrix[4] - left[row]!.matrix[4] - separation) < 0.001);
});

const encode = (text: string) => new TextEncoder().encode(text);
function deck(widths: readonly number[], frameWidth: number, relative = false) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:table="table" xmlns:text="text" xmlns:fo="fo">
    <office:automatic-styles>${widths.map((width, index) => `<style:style style:name="col${index}" style:family="table-column"><style:table-column-properties style:${relative ? "rel-column-width" : "column-width"}="${width}${relative ? "*" : "pt"}"/></style:style>`).join("")}</office:automatic-styles>
    <office:body><office:presentation><draw:page><draw:frame svg:x="100pt" svg:y="100pt" svg:width="${frameWidth}pt" svg:height="200pt"><table:table>
      ${widths.map((_, index) => `<table:table-column table:style-name="col${index}"/>`).join("")}
      <table:table-row>${widths.map((_, index) => `<table:table-cell><text:p>${index === 0 ? "A" : "B"} alpha beta gamma delta epsilon zeta eta theta</text:p></table:table-cell>`).join("")}</table:table-row>
    </table:table></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
}

for (const [widths, frameWidth, relative] of [
  [[72, 216], 288, false], [[216, 72], 288, false],
  [[72, 216], 384, false], [[216, 72], 192, false],
  [[1, 3], 288, true], [[3, 1], 288, true]
] as const) it(`keeps ${widths.join(":")} ${relative ? "relative" : "absolute"} columns and wrapped text within a ${frameWidth}pt frame`, async () => {
  const display = await convert(deck(widths, frameWidth, relative));
  const bounds = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
  assert.equal(bounds.length, 1);
  assert.equal(bounds[0]!.width, frameWidth);
  const firstWidth = frameWidth * widths[0] / (widths[0] + widths[1]);
  const split = display.glyphs.findIndex(glyph => glyph.unicode === "B");
  assert.ok(split > 0);
  const cells = [display.glyphs.slice(0, split), display.glyphs.slice(split)];
  assert.ok(Math.abs(cells[1]![0]!.matrix[4] - cells[0]![0]!.matrix[4] - firstWidth) < 0.001);
  for (let column = 0; column < 2; column++) {
    const glyphs = cells[column]!, left = bounds[0]!.x + (column ? firstWidth : 0), right = left + (column ? frameWidth - firstWidth : firstWidth);
    assert.equal(glyphs.map(glyph => glyph.unicode).join("").split(" ").join(""), `${column ? "B" : "A"}alphabetagammadeltaepsilonzetaetatheta`);
    assert.ok(new Set(glyphs.map(glyph => glyph.baselineY)).size > 1, "cell text wraps");
    assert.ok(glyphs.every(glyph => glyph.matrix[4] >= left && glyph.matrix[4] + glyph.advanceWidth <= right + 0.001), "glyphs stay inside their column");
  }
});
