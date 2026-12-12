import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { parseHtmlBlocks } from "./html.js";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!DOCTYPE html><html><body>${body}</body></html>`);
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
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

for (const route of ["command", "file"] as const) {
  // Recorded @matbee/libreoffice-converter@2.7.2 WASM relative column starts.
  // Different widest cells in each row exercise natural sizing across all rows.
  for (const [border, padding, offsets] of [
    [0, 0, [34.5, 85]], [0, 4, [40.5, 97]],
    [1, 0, [36.65, 88.55]], [1, 4, [41.25, 97.75]],
    [2, 0, [37.4, 89.3]], [2, 4, [42, 98.5]],
    [4, 0, [38.9, 90.8]], [4, 4, [43.5, 100]]
  ] as const) test(`HTML natural border=${border} padding=${padding} matches recorded columns (${route})`, async () => {
    const display = await convert(`<table border="${border}" cellpadding="${padding}" style="font-family:Arial;font-size:12pt"><tr><td>A</td><td>BBBBBB</td><td>Z</td></tr><tr><td>AAAA</td><td>B</td><td>ZZ</td></tr></table>`, route);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(''), 'ABBBBBBZAAAABZZ');
    for (const [row, indices] of [[0, 1, 7], [8, 12, 13]].entries()) {
      for (const [column, index] of indices.entries()) {
        const actual = display.glyphs[index]!.matrix[4] - display.glyphs[indices[0]!]!.matrix[4];
        const expected = column === 0 ? 0 : offsets[column - 1]!;
        // The existing text measurement differs by at most two twips here.
        assert.ok(Math.abs(actual - expected) < 0.101, `row ${row}, column ${column}: ${actual} vs ${expected}`);
      }
    }
    assert.equal(display.paths.some(path => path.strokeColor), border > 0);
  });

  test(`HTML natural omitted border reserves width without painting (${route})`, async () => {
    for (const border of ['border="0"', 'border="1"', '']) {
      const display = await convert(`<table ${border} style="font-family:Arial;font-size:12pt"><tr><td>AAAAAAAAAAAA</td><td>Z</td></tr></table>`, route);
      const expected = border === 'border="0"' ? 101.35 : 102.1;
      assert.ok(Math.abs(display.glyphs[12]!.matrix[4] - display.glyphs[0]!.matrix[4] - expected) < 0.051);
      assert.equal(display.paths.some(path => path.strokeColor), border === 'border="1"');
    }
    // An omitted border reserves only the outside edges, even with zero padding.
    for (const padding of [0, 4]) {
      const body = `cellpadding="${padding}" style="font-family:Arial;font-size:12pt"><tr><td>A</td><td>BBBBBB</td><td>Z</td></tr><tr><td>AAAA</td><td>B</td><td>ZZ</td></tr></table>`;
      const zero = await convert(`<table border="0" ${body}`, route);
      const omitted = await convert(`<table ${body}`, route);
      assert.equal(omitted.paths.length, 0);
      for (const index of [1, 7, 12, 13]) {
        const difference = (omitted.glyphs[index]!.matrix[4] - omitted.glyphs[0]!.matrix[4]) - (zero.glyphs[index]!.matrix[4] - zero.glyphs[0]!.matrix[4]);
        assert.ok(Math.abs(difference - 0.75) < 0.001);
      }
    }
  });
  test(`HTML fixed-width columns follow content proportions across rows (${route})`, async () => {
    const offsets: number[] = [];
    // Recorded LibreOffice WASM offsets: 108.65, 181.75, 40.35, 193.25pt.
    // Assert relative positions, independent of the table origin.
    for (const rows of [ [["AA", "AA"]], [["WWWWWWWW", "AA"]], [["AA", "WWWWWWWW"]],
      [["WWWW", "I"], ["a b c d e f g h i j", "Z"]] ]) {
      const body = `<table border="${rows.length > 1 ? 1 : 0}" width="300">${rows.map(row => `<tr>${row.map(text =>
        `<td style="font-family:Arial;font-size:12pt">${text}</td>`).join("")}</tr>`).join("")}</table>`;
      const display = await convert(body, route);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), rows.flat().join(""));
      const first = display.glyphs[0]!, second = display.glyphs[rows[0]![0]!.length]!;
      offsets.push(second.matrix[4] - first.matrix[4]);
      assert.ok(display.glyphs.every(glyph => glyph.bbox[0] >= first.matrix[4] && glyph.bbox[2] < first.matrix[4] + 225 - 6));
      if (rows.length > 1) {
        assert.equal(display.glyphs[5]!.matrix[4], first.matrix[4]);
        assert.equal(display.glyphs.at(-1)!.matrix[4], second.matrix[4]);
      }
    }
    assert.ok(offsets[1]! - offsets[0]! > 60, `long first column: ${offsets}`);
    assert.ok(offsets[0]! - offsets[2]! > 60, `long second column: ${offsets}`);
    for (const [index, expected] of [108.65, 181.75, 40.35, 193.25].entries()) {
      assert.ok(Math.abs(offsets[index]! - expected) < 0.1, `control ${index}: ${offsets[index]} versus ${expected}`);
    }
    assert.ok(offsets[3]! - offsets[0]! > 60, `all rows contribute: ${offsets}`);
  });

  // Recorded @matbee/libreoffice-converter@2.7.2 WASM path extents:
  // 75.75 / 150.75 / 300.75pt, including the unchanged 0.75pt border.
  for (const pixels of [100, 200, 400]) test(`HTML table width ${pixels}px reaches PDF geometry (${route})`, async () => {
    const display = await convert(`<table border="1" width="${pixels}"><tr><td>A</td><td>B</td></tr></table>`, route);
    const path = display.paths[0]!, rectangle = path.segments[0]!;
    assert.equal(rectangle.kind, "rect");
    if (rectangle.kind !== "rect") return;
    assert.ok(Math.abs(rectangle.width + path.strokeWidth - (pixels * 0.75 + 0.75)) < 0.001);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "AB");
    assert.ok(display.glyphs.every(glyph => glyph.bbox[0] >= rectangle.x && glyph.bbox[2] < rectangle.x + rectangle.width));
    assert.ok(display.paths.slice(1).every(path => path.segments.every(segment =>
      !("x" in segment) || segment.x > rectangle.x && segment.x < rectangle.x + rectangle.width)));
  });

  test(`HTML numeric widths retain one-cell and multi-row contents (${route})`, async () => {
    for (const rows of ["<tr><td>A</td></tr>", "<tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr>"]) {
      const display = await convert(`<table border="1" width="100">${rows}</table>`, route);
      const rectangles = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
      assert.ok(rectangles.length > 0);
      assert.ok(rectangles.every(rectangle => Math.abs(rectangle.width - 75) < 0.001));
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), rows.includes("B") ? "ABCD" : "A");
      if (rows.includes("B")) {
        assert.equal(display.glyphs[0]!.matrix[4], display.glyphs[2]!.matrix[4]);
        assert.equal(display.glyphs[1]!.matrix[4], display.glyphs[3]!.matrix[4]);
        assert.ok(display.glyphs[0]!.baselineY > display.glyphs[2]!.baselineY);
      }
    }
  });

  for (const pixels of [20, 200]) test(`HTML width ${pixels}px respects word minimums and wraps cells (${route})`, async () => {
    const content = "WIDEWORD alpha beta gamma delta alpha beta gamma delta";
    const display = await convert(`<table border="1" width="${pixels}"><tr><td>${content}</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>`, route);
    const rectangle = display.paths[0]!.segments[0]!;
    assert.equal(rectangle.kind, "rect");
    if (rectangle.kind !== "rect") return;
    if (pixels === 20) assert.ok(rectangle.width > pixels * 0.75, "unbreakable words set a content minimum");
    else assert.ok(Math.abs(rectangle.width - 150) < 0.001);
    const cell = display.glyphs.slice(0, -3), neighbor = display.glyphs.at(-3)!;
    assert.equal(cell.map(glyph => glyph.unicode).join("").split(" ").join(""), content.split(" ").join(""));
    assert.equal(display.glyphs.slice(-3).map(glyph => glyph.unicode).join(""), "BCD");
    assert.equal(new Set(cell.slice(0, 8).map(glyph => glyph.baselineY)).size, 1, "minimum-width word stays intact");
    assert.ok(new Set(cell.map(glyph => glyph.baselineY)).size > 1);
    assert.ok(cell.every(glyph => glyph.bbox[0] >= rectangle.x && glyph.bbox[2] < neighbor.matrix[4] - 1.4));
    assert.ok(neighbor.bbox[2] < rectangle.x + rectangle.width);
    assert.ok(display.glyphs.at(-2)!.bbox[3] < Math.min(...cell.map(glyph => glyph.bbox[1])));
  });
}

test("HTML fixed widths scale natural columns and give wrapping space to flexible content", () => {
  const widths = (pixels: number, first: string, second = "AA") => parseHtmlBlocks(
    `<table width="${pixels}"><tr><td style="font-family:Arial;font-size:12pt">${first}</td><td style="font-family:Arial;font-size:12pt">${second}</td></tr></table>`
  )[0]!.columnWidths!;
  const narrow = widths(300, "WWWWWWWW"), wide = widths(600, "WWWWWWWW");
  for (const [index, width] of narrow.entries()) assert.ok(Math.abs(wide[index]! - width * 2) < 0.001);
  const minimum = widths(1, "alpha beta gamma delta alpha beta gamma delta");
  for (const pixels of [120, 150, 200]) {
    const actual = widths(pixels, "alpha beta gamma delta alpha beta gamma delta");
    assert.equal(actual[1], minimum[1], "an unbreakable short cell needs no share of the wrapping space");
    assert.ok(actual[0]! >= minimum[0]!);
    assert.ok(Math.abs(actual[0]! + actual[1]! - pixels * 0.75) < 0.001);
  }
  assert.deepEqual(widths(300, "WWWW<br>WWWW"), widths(300, "WWWW"), "explicit breaks bound the natural line width");
  assert.deepEqual(widths(300, '<span style="font-size:24pt">WW</span>WW'), widths(300, "WWWWWW"), "effective run sizes determine content widths");
});

test("HTML nonnumeric table widths retain existing geometry", async () => {
  for (const attribute of ['width="50%"', 'style="width:100px"', 'width="0"', 'width="-1"', 'width="invalid"', 'width="1e100"']) {
    const body = `<table border="1" ${attribute}><tr><td>A</td><td>B</td></tr></table>`;
    assert.equal(parseHtmlBlocks(body)[0]!.columnWidths, undefined);
    const display = await convert(body, "command"), rectangle = display.paths[0]!.segments[0]!;
    assert.equal(rectangle.kind, "rect");
    if (rectangle.kind === "rect") assert.equal(rectangle.width, 526.95);
  }
});

for (const width of [' width="100"', ""]) for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`HTML table${width} preserves input and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = new TextEncoder().encode(`<table${width}><tr><td>alpha beta gamma delta</td><td>B</td></tr></table>`);
  const previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.html", source); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort();}}, stderr: {async write() {}}
    }), failure === "cancellation" ? {name: "AbortError"} : /limit exceeded/i);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

for (const route of ["command", "file"] as const) {
  // Recorded LibreOffice WASM 2.7.2: first-cell origin 58.2pt in all controls.
  for (const [text, origin] of [["A", 71.5], ["AAAAAAAAAAAA", 159.55], ["WWWWWWWWWWWW", 199.4]] as const) {
    test(`HTML natural table measures ${text} (${route})`, async () => {
      const display = await convert(`<table border="0"><tr><td style="font-family:Arial;font-size:12pt">${text}</td><td style="font-family:Arial;font-size:12pt">Z</td></tr></table>`, route);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), text + "Z");
      assert.ok(Math.abs(display.glyphs.at(-1)!.matrix[4] - display.glyphs[0]!.matrix[4] - (origin - 58.2)) < 0.1);
      assert.equal(new Set(display.glyphs.map(glyph => glyph.baselineY)).size, 1);
      assert.equal(display.paths.length, 0);
    });
  }
  // Recorded @matbee/libreoffice-converter@2.7.2 WASM column-origin differences
  // for WWWW at 8, 8.25, 9, 10, 10.5, 11 and 12pt. Compare against the 12pt
  // control to cancel the independent cellspacing/origin/padding differences.
  for (const [family, expected] of [
    ["Arial", [32.15, 32.15, 35, 37.8, 40.65, 43.45, 46.3]],
    ["Courier New", [20.8, 20.8, 22.6, 24.4, 26.2, 28, 29.8]]
  ] as const) test(`HTML natural ${family} columns use device metrics and retain authored sizes (${route})`, async () => {
    const widths: number[] = [];
    for (const size of [8, 8.25, 9, 10, 10.5, 11, 12]) {
      const display = await convert(`<table border="0" cellpadding="0" cellspacing="0"><tr><td style="font-family:${family};font-size:${size}pt">WWWW</td><td style="font-family:Arial;font-size:12pt">Z</td></tr></table>`, route);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "WWWWZ");
      assert.ok(display.glyphs.slice(0, 4).every(glyph => glyph.fontSize === size));
      assert.equal(new Set(display.glyphs.slice(0, 4).map(glyph => glyph.baselineY)).size, 1, "the recorded word fits on one line");
      widths.push(display.glyphs[4]!.matrix[4] - display.glyphs[0]!.matrix[4]);
      assert.equal(display.paths.length, 0);
    }
    for (const [index, width] of widths.entries()) {
      const delta = width - widths.at(-1)!;
      assert.ok(Math.abs(delta - (expected[index]! - expected.at(-1)!)) < 0.1, `${family} control ${index}: ${delta}`);
    }
    assert.equal(widths[0], widths[1], "8pt and 8.25pt share the same device font height");
  });
  test(`HTML natural columns measure each effective run across rows (${route})`, async () => {
    const widths: number[] = [];
    for (const size of [8, 8.25]) {
      const display = await convert(`<table border="1"><tr><td>A</td><td>Z</td></tr><tr><td style="font-family:Arial;font-size:${size}pt">WW<span style="font-family:Courier New;font-size:10pt">WW</span><b>WW</b></td><td>Z</td></tr></table>`, route);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "AZWWWWWWZ");
      const neighbors = display.glyphs.filter(glyph => glyph.unicode === "Z");
      assert.equal(neighbors[0]!.matrix[4], neighbors[1]!.matrix[4]);
      assert.deepEqual(display.glyphs.slice(2, 8).map(glyph => glyph.fontSize), [size, size, 10, 10, size, size]);
      widths.push(neighbors[0]!.matrix[4] - display.glyphs[0]!.matrix[4]);
    }
    assert.equal(widths[0], widths[1]);
  });
  test(`HTML natural columns use widest row and effective styles (${route})`, async () => {
    const display = await convert('<table border="1" style="font-family:Arial;font-size:12pt"><tr><td>A</td><td>Z</td></tr><tr><td>WWWWWWWWWWWW</td><td>Z</td></tr></table>', route);
    const neighbors = display.glyphs.filter(glyph => glyph.unicode === "Z");
    assert.equal(neighbors[0]!.matrix[4], neighbors[1]!.matrix[4]);
    assert.ok(Math.abs(neighbors[0]!.matrix[4] - display.glyphs[0]!.matrix[4] - 141.95) < 0.1);
  });
  for (const text of ["alpha beta gamma delta ".repeat(20).trim(), "W".repeat(150)]) {
    test(`HTML natural table bounds and wraps ${text.slice(0, 10)} (${route})`, async () => {
      const display = await convert(`<table border="1"><tr><td>${text}</td><td>Z</td></tr></table>`, route);
      const rectangle = display.paths[0]!.segments[0]!;
      assert.equal(rectangle.kind, "rect");
      if (rectangle.kind !== "rect") return;
      assert.ok(rectangle.width <= 526.95);
      assert.ok(new Set(display.glyphs.map(glyph => glyph.baselineY)).size > 1);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").split(" ").join(""), (text + "Z").split(" ").join(""));
      assert.ok(display.glyphs.every(glyph => glyph.bbox[2] <= rectangle.x + rectangle.width + 1));
    });
  }
}

test("HTML natural table retains cell image dimensions", async () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAS0lEQVR4nO3PAQkAMAzAsO/+Pf8yBiUxUDrv7JizU74r1UWG6wzXGa4zXGe4znCd4TrDdYbrDNcZrjNcZ7jOcJ3hOsN1husM1xmu+7rzAk8kgAupAAAAAElFTkSuQmCC";
  const display = await convert(`<table border="1"><tr><td><img src="data:image/png;base64,${png}" width="160" height="80"></td><td>Z</td></tr></table>`, "command");
  assert.equal(display.images.length, 1);
  assert.deepEqual(display.images[0]!.matrix.slice(0, 4), [120, 0, 0, 60]);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Z");
  assert.ok(display.glyphs[0]!.matrix[4] >= display.images[0]!.matrix[4] + 120);
});
