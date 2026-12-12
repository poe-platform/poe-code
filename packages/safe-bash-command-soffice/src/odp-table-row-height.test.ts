import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSofficeFileCli } from "./index.js";

// Recorded with @matbee/libreoffice-converter 2.7.2 (LibreOfficeDev 24.8.8.0.0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1), never invoked by tests.
// Row-start separation: plain/zero/omitted/short = 72pt; unequal = 36pt.
// Four-line overflow grows to 95.045pt; wrapped content grows to 256.280pt.
// Content metrics remain the renderer's own; these tests check growth and containment.
async function convert(name: string) {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-table-row-height/${name}.odp`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odp"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    const display = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    const rows = display.paths.filter(path => path.strokeColor).flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
    return {rows, glyphs: display.glyphs};
  } finally { await fs.destroy(); }
}

for (const [name, heights] of [["odp-table-plain", [72, 72]], ["odp-table-rows", [36, 108]], ["short", [72, 72]]] as const) {
  it(`preserves authored ODP row heights: ${name}`, async () => {
    const {rows, glyphs} = await convert(name);
    assert.equal(rows.length, 2);
    // Existing 18pt cell metrics can add 0.4pt to the 36pt minimum.
    rows.forEach((row, index) => assert.ok(Math.abs(row.height - heights[index]!) < 0.5, `${row.height} vs ${heights[index]}`));
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "A1B1A2B2");
    assert.ok(Math.abs(glyphs[0]!.matrix[5] - glyphs[4]!.matrix[5] - heights[0]) < 0.5);
  });
}

it("uses the table frame for zero and omitted row heights, as LibreOffice WASM does", async () => {
  const zero = await convert("zero"), omitted = await convert("omitted");
  assert.deepEqual(zero, omitted);
  for (const row of zero.rows) assert.ok(Math.abs(row.height - 72) < 0.002);
  assert.equal(zero.glyphs.map(glyph => glyph.unicode).join(""), "A1B1A2B2");
});

for (const name of ["overflow", "wrapped"]) {
  it(`grows undersized ODP rows and keeps ${name} text inside each row`, async () => {
    const {rows, glyphs} = await convert(name);
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.height > 72));
    const expected = name === "overflow" ? "A1morelineshereB1morelineshereA2morelineshereB2morelineshere" : "Wrapped words ".repeat(12).trim().repeat(4);
    assert.equal(glyphs.map(glyph => glyph.unicode).join("").split(" ").filter(Boolean).join(" "), expected.split(" ").filter(Boolean).join(" "));
    for (let row = 0; row < 2; row++) for (const glyph of glyphs.slice(row * glyphs.length / 2, (row + 1) * glyphs.length / 2)) {
      assert.ok(glyph.matrix[5] - glyph.fontSize * 0.2 >= rows[row]!.y - 0.002);
      assert.ok(glyph.matrix[5] + glyph.fontSize <= rows[row]!.y + rows[row]!.height + 0.002);
    }
  });
}

it("inherits row heights from common styles into automatic row styles", async () => {
  assert.deepEqual(await convert("inherited"), await convert("odp-table-rows"));
});
