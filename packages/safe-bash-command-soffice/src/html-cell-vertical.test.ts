import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  try {
    await writeFuseFile(fs, "/input.html", source);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    const points = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
    const left = Math.min(...points.map(point => point.x)) + 0.375;
    const right = Math.max(...points.map(point => point.x)) - 0.375;
    const dividers = display.paths.filter(path => path.strokeWidth === 0.1).flatMap(path => path.segments.slice(0, 1)).filter(segment => segment.kind === "move").map(segment => segment.y);
    const edges = points.length ? [Math.max(...points.map(point => point.y)), ...dividers, Math.min(...points.map(point => point.y))] : [];
    const rows = edges.slice(1).map((bottom, index) => ({x: left, y: bottom, width: right - left, height: edges[index]! - bottom}));
    return {...display, rows};
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.01, `${actual} != ${expected}`);
const style = 'style="font-family:Arial;font-size:12pt"';
// Recorded @matbee/libreoffice-converter 2.7.2 WASM baselines, relative to AA.
// Table origin/padding is independent: top=0, middle/omitted=13.8, bottom=27.6pt.
const cases = [
  ["", "", "", 13.8],
  ["", "", 'valign="top"', 0],
  ["", 'valign="top"', "", 0],
  ["", "", 'valign="middle"', 13.8],
  ["", 'valign="middle"', "", 13.8],
  ["", "", 'valign="bottom"', 27.6],
  ["", 'valign="bottom"', "", 27.6],
  ['valign="top"', "", "", 0],
  ['valign="bottom"', "", "", 27.6],
  ['valign="bottom"', 'valign="middle"', "", 13.8],
  ['valign="bottom"', 'valign="middle"', 'valign="top"', 0],
  ['valign="top"', 'valign="bottom"', 'valign="MiDdLe"', 13.8],
  ['valign="bottom"', 'valign="unknown"', 'valign="unknown"', 27.6]
] as const;
for (const route of ["command", "file"] as const) {
  test(`HTML cell valign resolves cell, row and table defaults (${route})`, async () => {
    const body = (table: string, row: string, cell: string) => `<table border="0" ${table}><tr ${row}><td ${style}>AA<br>BB<br>CC</td><td ${cell} ${style}>Z</td></tr></table>`;
    const control = await convert(body("", "", 'valign="top"'), route);
    for (const [table, row, cell, shift] of cases) {
      const display = await convert(body(table, row, cell), route);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "AABBCCZ");
      near(display.glyphs[0]!.baselineY - display.glyphs[6]!.baselineY, shift);
      for (let index = 0; index < 6; index++) near(display.glyphs[index]!.baselineY, control.glyphs[index]!.baselineY);
      near(display.glyphs[0]!.baselineY - display.glyphs[2]!.baselineY, 13.8);
      near(display.glyphs[2]!.baselineY - display.glyphs[4]!.baselineY, 13.8);
      assert.deepEqual(display.paths, control.paths);
    }
  });

  test(`HTML valign is scoped to each row, cell and table (${route})`, async () => {
    const display = await convert(`<table border="1" ${style}><tr valign="bottom"><td>AA<br>BB<br>CC</td><th>Z</th></tr><tr><td>Q</td><td>DD<br>EE</td></tr></table><table ${style}><tr><td>FF<br>GG<br>HH</td><td>R</td></tr></table>`, route);
    const text = display.glyphs.map(glyph => glyph.unicode).join("");
    assert.equal(text, "AABBCCZQDDEEFFGGHHR");
    const baseline = (value: string) => display.glyphs[text.indexOf(value)]!.baselineY;
    near(baseline("Z"), baseline("CC"));
    near(baseline("DD") - baseline("Q"), 6.9);
    near(baseline("FF") - baseline("R"), 13.8);
    const rows = display.rows;
    assert.equal(rows.length, 2);
    near(rows[1]!.y + rows[1]!.height, rows[0]!.y);
    assert.ok(display.glyphs.slice(7, 12).every(glyph => glyph.bbox[3] < rows[0]!.y));
  });

  test(`HTML valign moves image content within unchanged rows without overlap (${route})`, async () => {
    const png = Buffer.from(encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})).toString("base64");
    const body = (alignment: string) => `<table border="1" ${style}><tr><td>AA<br>BB<br>CC</td><td valign="${alignment}"><img src="data:image/png;base64,${png}" width="20" height="20"></td></tr><tr><td>Next</td><td>Row</td></tr></table>`;
    const control = await convert(body("top"), route);
    for (const [alignment, factor] of [["top", 0], ["middle", 0.5], ["bottom", 1]] as const) {
      const display = await convert(body(alignment), route), picture = display.images[0]!;
      assert.equal(display.images.length, 1);
      assert.deepEqual(display.paths, control.paths);
      assert.deepEqual(display.glyphs, control.glyphs);
      const row = display.rows[0]!;
      const padding = 1.4;
      near(control.images[0]!.matrix[5] - picture.matrix[5], (row.height - padding * 2 - 0.75 - 0.15 - 15) * factor);
      assert.deepEqual(picture.matrix.slice(0, 4), [15, 0, 0, 15]);
      assert.ok(picture.matrix[5] >= row.y + padding - 0.01);
      assert.ok(picture.matrix[5] + 15 <= row.y + row.height - padding + 0.01);
      assert.ok(display.glyphs.slice(6).every(glyph => glyph.bbox[3] < picture.matrix[5]));
    }
  });
}
