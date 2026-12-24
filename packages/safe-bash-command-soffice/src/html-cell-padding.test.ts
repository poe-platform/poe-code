import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseHtmlBlocks} from "./html.js";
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
// Recorded LibreOffice WASM 2.7.2: omitted/0/2/8px insets are 1.4/0/1.5/6pt.
// Positive pixel padding has Writer's 28-twip minimum. Cell spacing is independent.
const cases = [["", 1.4], ['cellpadding="0"', 0], ['cellpadding="1"', 1.4],
  ['cellpadding="2"', 1.5], ['cellpadding="8"', 6], ['cellspacing="0"', 1.4],
  ['cellpadding="0" cellspacing="0"', 0]] as const;

for (const route of ["command", "file"] as const) {
  test(`HTML cellpadding controls horizontal and vertical PDF insets (${route})`, async () => {
    const zero = await convert(`<p ${style}>Body</p><table border="0" cellpadding="0"><tr><td ${style}>Cell</td></tr></table>`, route);
    for (const [attribute, padding] of cases) {
      const display = await convert(`<p ${style}>Body</p><table border="0" ${attribute}><tr><td ${style}>Cell</td></tr></table>`, route);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BodyCell");
      near(display.glyphs[4]!.matrix[4] - (display.glyphs[0]!.matrix[4] - 0.1), padding);
      near(zero.glyphs[4]!.baselineY - display.glyphs[4]!.baselineY, padding);
      near(display.glyphs[0]!.baselineY, zero.glyphs[0]!.baselineY);
      assert.equal(display.paths.length, 0);
    }
  });

  if (route === "command") for (const width of ['', 'width="1"']) test(`HTML padding contributes to ${width ? "minimum" : "natural"} column and row sizes (${route})`, async () => {
    const displays = [];
    for (const [attribute, padding] of cases.slice(0, 5)) {
      const display = await convert(`<table border="1" ${width} ${attribute} ${style}><tr><td>Wide</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>`, route);
      const rows = display.rows;
      assert.equal(rows.length, 2);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "WideBCD");
      near(display.glyphs[0]!.matrix[4], display.glyphs[5]!.matrix[4]);
      near(display.glyphs[4]!.matrix[4], display.glyphs[6]!.matrix[4]);
      near(display.glyphs[0]!.matrix[4] - rows[0]!.x, Math.max(padding, 1.4));
      for (const [index, row] of rows.entries()) {
        const glyphs = display.glyphs.slice(index ? 5 : 0, index ? 7 : 5);
        assert.ok(glyphs.every(glyph => glyph.bbox[1] >= row.y + padding - 0.05 && glyph.bbox[3] <= row.y + row.height - padding + 0.05));
      }
      displays.push({display, rows, padding});
    }
    const zero = displays[1]!;
    for (const {display, rows, padding} of displays) {
      // Zero-padding cells already reserve 1.4pt opposite a painted border.
      const borderClearance = padding > 0 ? 1.4 : 0;
      near(rows[0]!.width - zero.rows[0]!.width, 4 * padding - borderClearance);
      near(rows[0]!.height - zero.rows[0]!.height, 2 * (Math.max(padding, 1.4) - 1.4));
      near(display.glyphs[4]!.matrix[4] - display.glyphs[0]!.matrix[4] -
        (zero.display.glyphs[4]!.matrix[4] - zero.display.glyphs[0]!.matrix[4]), 2 * padding - borderClearance);
    }
  });

  if (route === "command") test(`HTML table padding stays local and contains large fonts and images (${route})`, async () => {
    const png = Buffer.from(encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})).toString("base64");
    const displays = [];
    for (const [attribute, padding] of cases.slice(0, 5)) {
      const display = await convert(`<p ${style}>Body</p><table border="1" width="1" valign="top" ${attribute}><tr><td style="font-family:Arial;font-size:36pt">Big</td><td><img src="data:image/png;base64,${png}" width="80" height="40"></td></tr><tr><td ${style}>Next</td><td>Peer</td></tr></table><table border="0"><tr><td ${style}>Default</td></tr></table><p ${style}>After</p>`, route);
      const row = display.rows[0]!;
      const big = display.glyphs.slice(4, 7), picture = display.images[0]!;
      assert.equal(big.map(glyph => glyph.unicode).join(""), "Big");
      assert.ok(big.every(glyph => glyph.bbox[1] >= row.y + padding - 0.05 && glyph.bbox[3] <= row.y + row.height - padding + 0.05));
      assert.deepEqual(picture.matrix.slice(0, 4), [60, 0, 0, 30]);
      assert.ok(picture.matrix[4] >= Math.max(...big.map(glyph => glyph.bbox[2])) + padding);
      assert.ok(picture.matrix[4] + picture.matrix[0] + padding <= row.x + row.width);
      near(picture.matrix[5] + picture.matrix[3] + Math.max(padding, 1.4) + 0.75, row.y + row.height);
      assert.ok(picture.matrix[5] >= row.y + padding - 0.05);
      const text = display.glyphs.map(glyph => glyph.unicode).join("");
      assert.equal(text, "BodyBigNextPeerDefaultAfter");
      near(display.glyphs[text.indexOf("Default")]!.matrix[4] - (display.glyphs[0]!.matrix[4] - 0.1), 1.4);
      near(display.glyphs[text.indexOf("After")]!.matrix[4], display.glyphs[0]!.matrix[4]);
      assert.ok(display.glyphs[7]!.bbox[3] < row.y);
      displays.push({width: row.width, padding});
    }
    for (const {width, padding} of displays) near(width - displays[1]!.width, 4 * padding - (padding > 0 ? 1.4 : 0));
  });
}

test("HTML cellpadding preserves zero, defaults and the positive pixel minimum during parsing", () => {
  for (const [attribute, padding] of cases) {
    const blocks = parseHtmlBlocks(`<table ${attribute} width="1"><tr><td>Cell</td></tr></table><table><tr><td>Default</td></tr></table>`);
    assert.deepEqual(blocks[0]!.cellParagraphs![0]![0]![0]!.margins, [padding, padding]);
    assert.deepEqual(blocks[1]!.cellParagraphs![0]![0]![0]!.margins, [1.4, 1.4]);
  }
});

test("HTML zero padding keeps empty fixed-width columns finite", async () => {
  const body = '<table border="1" width="100" cellpadding="0"><tr><td></td><td></td></tr></table><p>After</p>';
  const widths = parseHtmlBlocks(body)[0]!.columnWidths!;
  assert.equal(widths.length, 2);
  assert.ok(widths.every(width => Number.isFinite(width) && width > 0));
  near(widths.reduce((sum, width) => sum + width, 0), 75);
  const display = await convert(body, "command");
  const row = display.rows[0]!;
  near(row.width, 75);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "After");
});

test("HTML padding reduces wrapping space without changing line pitch or table width", async () => {
  const text = "alpha beta alpha beta alpha beta";
  const displays = [];
  for (const padding of [0, 24]) {
    const display = await convert(`<table border="1" width="120" cellpadding="${padding}" ${style}><tr><td>${text}</td></tr><tr><td>Next</td></tr></table>`, "command");
    const row = display.rows[0]!;
    near(row.width, 90);
    const glyphs = display.glyphs.slice(0, -4);
    assert.equal(glyphs.map(glyph => glyph.unicode).join("").split(" ").join(""), text.split(" ").join(""));
    const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
    for (let index = 1; index < lines.length; index++) near(lines[index - 1]! - lines[index]!, 13.8);
    assert.ok(glyphs.every(glyph => glyph.bbox[2] <= row.x + row.width - padding * 0.75));
    assert.ok(display.glyphs.at(-4)!.bbox[3] < row.y);
    displays.push(lines.length);
  }
  assert.ok(displays[1]! > displays[0]!);
});

// Recorded LibreOffice WASM 2.7.2: visible borders enforce 28 twips even
// with cellpadding=0; borderless controls retain zero. Explicit cell fonts
// avoid the oracle's independent table font inheritance difference.
for (const route of ["command"] as const) {
  for (const columns of [1, 2]) for (const border of columns === 1 ? [0, 1, 4, 8] : [0, 4])
    for (const spacing of columns === 1 ? [0, 2] : [0]) for (const padding of columns === 1 ? [0, 1, 4] : [0, 4]) {
      test(`HTML border clearance c${columns} b${border} s${spacing} p${padding} (${route})`, async () => {
        const display = await convert(`<table border="${border}" cellspacing="${spacing}" cellpadding="${padding}" width="200"><tr>${`<td ${style}>A</td>`.repeat(columns)}</tr></table><p ${style}>After</p>`, route);
        const expected = padding === 4 ? 3 : border > 0 || padding > 0 ? 1.4 : 0;
        near(display.glyphs[0]!.matrix[4] - (display.glyphs[columns]!.matrix[4] - 0.1), expected);
        assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "A".repeat(columns) + "After");
        assert.ok(display.glyphs.every(glyph => glyph.fontSize === 12 && glyph.fontName === "LiberationSans"));
        assert.ok(display.glyphs.every(glyph => glyph.color.r === 0 && glyph.color.g === 0 && glyph.color.b === 0));
        // Recorded matching-font baselines: 39.6/53.4pt for the zero control,
        // plus border thickness and resolved vertical distance on each side.
        near(792 - display.glyphs[0]!.baselineY, 39.6 + border * 0.75 + expected);
        near(792 - display.glyphs[columns]!.baselineY, 53.4 + 2 * (border * 0.75 + expected));
        assert.equal(display.paths.some(path => path.strokeColor), border > 0);
      });
    }
  test(`HTML border clearance reduces wrapping width on both sides (${route})`, async () => {
    const displays = [];
    for (const padding of [0, 1]) displays.push(await convert(`<table border="4" cellpadding="${padding}" cellspacing="0" width="100"><tr><td ${style}>alpha beta gamma delta alpha beta gamma delta</td></tr></table>`, route));
    const positions = displays.map(display => display.glyphs.map(glyph => [glyph.unicode, glyph.matrix[4], glyph.baselineY - display.glyphs[0]!.baselineY]));
    assert.deepEqual(positions[0], positions[1]);
    assert.ok(new Set(displays[0]!.glyphs.map(glyph => glyph.baselineY)).size > 1);
  });
}
