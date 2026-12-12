import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><body>${body}</body></html>`);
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

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.051, `${actual} != ${expected}`);
const style = 'style="font-family:Arial;font-size:12pt"';
const cases = [['cellspacing="0"', 0], ['cellspacing="2"', 1.5], ['cellspacing="8"', 6], ["", 1.5]] as const;

for (const route of ["command", "file"] as const) {
  test(`HTML cellspacing retains the recorded two-row column deltas (${route})`, async () => {
    // Recorded @matbee/libreoffice-converter@2.7.2 WASM: 0/2/8px gives
    // second-column x=89.8/91.3/95.8pt with a constant first origin of 56.8pt.
    const displays = [];
    for (const [attribute] of cases) displays.push(await convert(
      `<table border="0" cellpadding="0" ${attribute}><tr><td ${style}>AAAA</td><td ${style}>Z</td></tr><tr><td ${style}>B</td><td>Q</td></tr></table>`, route));
    const zero = displays[0]!;
    for (const [index, display] of displays.entries()) {
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "AAAAZBQ");
      near(display.glyphs[4]!.matrix[4] - zero.glyphs[4]!.matrix[4], cases[index]![1]);
      near(display.glyphs[4]!.matrix[4], display.glyphs[6]!.matrix[4]);
      near(display.glyphs[0]!.matrix[4], zero.glyphs[0]!.matrix[4]);
      assert.deepEqual(display.glyphs.map(glyph => [glyph.fontSize, glyph.matrix.slice(0, 4), glyph.baselineY]),
        zero.glyphs.map(glyph => [glyph.fontSize, glyph.matrix.slice(0, 4), glyph.baselineY]));
      assert.equal(display.paths.length, 0);
    }
  });
}

// The command delegates to the file API; run the larger layout matrices once.
test(`HTML cellspacing composes with padding and borders across three columns (file)`, async () => {
  for (const padding of [0, 8]) for (const border of ['border="0"', 'border="1"', ""]) {
    const displays = [];
    for (const [attribute] of cases) displays.push(await convert(
      `<p ${style}>Before</p><table ${border} cellpadding="${padding}" ${attribute} ${style}><tr><td>AAAA</td><td>ZZ</td><td>Q</td></tr><tr><td>B</td><td>C</td><td>D</td></tr></table><table border="0" ${style}><tr><td>E</td><td>F</td></tr></table><p ${style}>After</p>`, "file"));
    const zero = displays[0]!;
    for (const [index, display] of displays.entries()) {
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAAAAZZQBCDEFAfter");
      // Writer floors painted border clearance at 28 twips, so spacing
      // first fills that existing clearance when authored padding is zero.
      const delta = padding === 0 && border === 'border="1"' ? [0, 0.1, 4.6, 0.1][index]! : cases[index]![1];
      for (const [column, positions] of [[0, [6, 13]], [1, [10, 14]], [2, [12, 15]]] as const) {
        for (const position of positions) near(display.glyphs[position]!.matrix[4] - zero.glyphs[position]!.matrix[4], column * delta);
      }
      const ruleGrowth = border === 'border="1"' && index > 0 ? 0.1 : 0;
      assert.deepEqual(display.glyphs.map(glyph => [glyph.fontSize, glyph.matrix.slice(0, 4)]),
        zero.glyphs.map(glyph => [glyph.fontSize, glyph.matrix.slice(0, 4)]));
      for (const [position, glyph] of display.glyphs.entries())
        near(zero.glyphs[position]!.baselineY - glyph.baselineY, position >= 13 ? ruleGrowth : 0);
      assert.deepEqual(display.glyphs.slice(0, 6), zero.glyphs.slice(0, 6));
      assert.deepEqual(display.glyphs.slice(16).map(glyph => [glyph.unicode, glyph.matrix[4]]),
        zero.glyphs.slice(16).map(glyph => [glyph.unicode, glyph.matrix[4]]), "following tables retain their horizontal layout");
      assert.equal(display.paths.some(path => path.strokeColor), border === 'border="1"');
      if (border === 'border="1"') {
        const rows = display.rows;
        const zeroRows = zero.rows;
        assert.equal(rows.length, 2);
        for (const [rowIndex, row] of rows.entries()) {
          // Three columns have four spacing contributions, including the trailing edge.
          near(row.width - zeroRows[rowIndex]!.width, 4 * delta);
          near(row.height - zeroRows[rowIndex]!.height, rowIndex === 0 ? ruleGrowth : 0);
        }
      }
    }
  }
});

test(`HTML cellspacing participates in fixed-width constraints (file)`, async () => {
  for (const width of [1, 300]) {
    const displays = [];
    for (const [attribute] of cases) displays.push(await convert(
      `<table border="1" width="${width}" cellpadding="0" ${attribute} ${style}><tr><td>AAAA</td><td>Z</td></tr><tr><td>B</td><td>Q</td></tr></table>`, "file"));
    const zero = displays[0]!, zeroRow = zero.rows[0]!;
    for (const [index, display] of displays.entries()) {
      const row = display.rows[0]!;
      // Recorded WASM minimum widths grow by .3/13.8pt for 2/8px spacing:
      // spacing first fills the visible border's existing clearance.
      near(row.width, width === 1 ? zeroRow.width + [0, 0.3, 13.8, 0.3][index]! : 225);
      near(display.glyphs[4]!.matrix[4], display.glyphs[6]!.matrix[4]);
      near(display.glyphs[0]!.matrix[4], zero.glyphs[0]!.matrix[4]);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "AAAAZBQ");
      assert.ok(display.glyphs.every(glyph => glyph.bbox[2] <= row.x + row.width));
      if (width === 1) near(display.glyphs[4]!.matrix[4] - zero.glyphs[4]!.matrix[4], [0, 0.1, 4.6, 0.1][index]!);
      else if (index === 2) assert.notEqual(display.glyphs[4]!.matrix[4], zero.glyphs[4]!.matrix[4], "fixed allocation uses the authored spacing");
    }
    assert.deepEqual(displays[1], displays[3], "omitted spacing keeps the 2px default");
  }
});
