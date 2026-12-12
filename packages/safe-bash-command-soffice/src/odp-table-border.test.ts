import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { OdpTableBorderLines, type OdpCellBorders } from "./odp-cell-borders.js";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odp"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odp-table-border/odp-table-${name}.odp`, import.meta.url)));

it("exports explicit ODP no-border without an invented grid", async () => {
  const display = await convert(await fixture("plain"));
  assert.equal(display.paths.filter(path => path.strokeColor).length, 0);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "A1B1A2B2");
});

it("matches recorded WASM solid borders, coalesced shared edges and corner extensions", async () => {
  // @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0,
  // core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: six red paths,
  // 3.55005pt PDF width for authored 2pt; outer corner extension 1.786pt.
  const display = await convert(await fixture("border"));
  const paths = display.paths.filter(path => path.strokeColor);
  assert.equal(paths.length, 6);
  for (const path of paths) {
    assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
    assert.ok(Math.abs(path.strokeWidth! - 3.55005) < 0.001);
  }
  const lines = paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    return {x1: start.x, y1: start.y, x2: end.x, y2: end.y};
  });
  const horizontal = lines.filter(line => line.y1 === line.y2), vertical = lines.filter(line => line.x1 === line.x2);
  assert.equal(horizontal.length, 3); assert.equal(vertical.length, 3);
  const left = Math.min(...vertical.map(line => line.x1)), right = Math.max(...vertical.map(line => line.x1));
  const top = Math.max(...horizontal.map(line => line.y1)), bottom = Math.min(...horizontal.map(line => line.y1));
  for (const line of horizontal) {
    assert.ok(Math.abs(left - line.x1 - 1.786) < 0.002);
    assert.ok(Math.abs(line.x2 - right - 1.786) < 0.002);
  }
  for (const line of vertical) {
    assert.ok(Math.abs(line.y1 - top - 1.786) < 0.002);
    assert.ok(Math.abs(bottom - line.y2 - 1.786) < 0.002);
  }
});

it("resolves conflicting shared edges once and splits runs when their paint changes", async () => {
  const red = {color: "ff0000", width: 3.55}, blue = {color: "0000ff", width: 1.75};
  const cells: OdpCellBorders[][] = [
    [{right: blue, bottom: red}, {left: red, bottom: null}],
    [{right: blue, top: blue}, {left: null, top: blue}]
  ];
  const table = {rows: 2, columns: 2, async cells() { return 2; }, async cellBorders(row: number, column: number) { return cells[row]![column]!; }, async *streamCell() {}};
  const renderer = new OdpTableBorderLines(table, new AbortController().signal);
  const lines = [];
  for (let row = 0; row < 2; row++) for await (const line of renderer.rowLines(row, 0, 100 - row * 50, 50 - row * 50, 50, row === 0, row === 1)) lines.push(line);
  assert.equal(lines.length, 4);
  const vertical = lines.filter(line => line.x1 === line.x2), horizontal = lines.filter(line => line.y1 === line.y2);
  assert.deepEqual(vertical.map(line => line.border), [red, blue]);
  assert.deepEqual(horizontal.map(line => line.border), [red, blue]);
  assert.ok(vertical.every(line => line.x1 === 50));
  assert.ok(horizontal.every(line => line.y1 === 50));
});

function styled(attributes: string, parent = 'fo:border="2pt solid #ff0000"') {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text" xmlns:table="table" xmlns:fo="fo"><office:automatic-styles><style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style><style:style style:name="Parent" style:family="table-cell"><style:table-cell-properties ${parent}/></style:style><style:style style:name="Cell" style:family="table-cell" style:parent-style-name="Parent"><style:table-cell-properties ${attributes}/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:frame draw:style-name="Neutral" svg:x="72pt" svg:y="72pt" svg:width="144pt" svg:height="72pt"><table:table><table:table-row><table:table-cell table:style-name="Cell"><text:p>A</text:p></table:table-cell></table:table-row></table:table></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
}
it("inherits cell borders and applies explicit edge overrides including none", async () => {
  const paths = (await convert(styled('fo:border-left="none" fo:border-top="1pt solid #0000ff"'))).paths.filter(path => path.strokeColor);
  assert.equal(paths.length, 3);
  const blue = paths.filter(path => path.strokeColor?.b === 1);
  assert.equal(blue.length, 1);
  assert.ok(Math.abs(blue[0]!.strokeWidth! - 1.75) < 0.001);
  assert.equal(paths.filter(path => path.strokeColor?.r === 1).length, 2);
  assert.equal((await convert(styled('fo:border="none"'))).paths.filter(path => path.strokeColor).length, 0);
});

for (const mode of ["cancel", "budget"] as const) it(`preserves existing output and source on border export ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = await fixture("border"), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
