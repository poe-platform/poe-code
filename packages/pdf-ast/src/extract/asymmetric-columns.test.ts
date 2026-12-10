import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PdfDocument } from "../document.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { PdfDisplayList, PdfPlacedGlyph } from "../ast.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { extractPageFromDisplayList, formatExtractedPageText } from "./text.js";
import { streamLogicalTextChunks } from "./logical-text-stream.js";

function glyph(unicode: string, x: number, y: number, width: number): PdfPlacedGlyph {
  return { unicode, charCode: 65, bbox: [x, y, x + width, y + 10], baselineY: y,
    advanceWidth: width, matrix: [1, 0, 0, 1, x, y], fontSize: 10, fontName: "Helvetica", color: { r: 0, g: 0, b: 0 } };
}

for (const retained of [false, true]) {
  async function extract(glyphs: readonly PdfPlacedGlyph[], width = 960) {
    if (!retained) {
      const display: PdfDisplayList = { pageIndex: 0, width, height: 540, rotation: 0, glyphs, paths: [], images: [], operations: [], annotations: [] };
      return formatExtractedPageText(extractPageFromDisplayList(display, { mode: "logical" }));
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    const index = await PdfRawTextIndex.create(glyphs, { fs: fs, directory: "/scratch" }, { mode: "logical", pageWidth: width });
    let output = "";
    try { for await (const chunk of streamLogicalTextChunks(index)) output += new TextDecoder().decode(chunk); }
    finally { await index.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    return output;
  }

  for (const headerX of [308, 392]) it(`keeps an inset heading in its column: x=${headerX} (retained=${retained})`, async () => {
    const glyphs = [glyph("Left header", 142, 723, 70), glyph("Right header", headerX, 723, 70)];
    for (let row = 0; row < 3; row++) glyphs.push(
      glyph(`Left ${row}`, 58, 709 - row * 14, 70),
      glyph(`Right ${row}`, 308, 709 - row * 14, 70),
    );
    glyphs.push(glyph("Table caption", 58, 667, 195));
    expect((await extract(glyphs, 612)).split("\n").filter(Boolean)).toEqual([
      "Left header", "Left 0", "Left 1", "Left 2", "Table caption",
      "Right header", "Right 0", "Right 1", "Right 2",
    ]);
  });

  it(`keeps asymmetric prose columns and a financial sidebar separate (retained=${retained})`, async () => {
    const left = ["We reiterate our EUR 8.00 target price and Accumulate", "rating with returns supported by earnings", "thanks to earnings growth and the dividend."];
    const middle = ["pressures due to the guidance and outlook", "Our forecast for 2026-", "2027 increased after the report."];
    const glyphs: PdfPlacedGlyph[] = [];
    for (let row = 0; row < 3; row++) glyphs.push(glyph(left[row]!, 27, 480 - row * 14, 280), glyph(middle[row]!, 335, 480 - row * 14, 280), glyph(`EUR ${row + 10}`, 670, 480 - row * 14, 50));
    expect(await extract(glyphs)).toBe(left.join("\n") + "\n\n" + "pressures due to the guidance and outlook\nOur forecast for 20262027 increased after the report." + "\n\nEUR 10\nEUR 11\nEUR 12");
  });

  it(`keeps numeric sidebar cells out of continuous prose (retained=${retained})`, async () => {
    const glyphs: PdfPlacedGlyph[] = [];
    const left = ["Left first", "Left second", "Left third"];
    const middle = ["Middle first", "Middle second", "Middle third"];
    for (let row = 0; row < 3; row++) glyphs.push(
      glyph(left[row]!, 27, 480 - row * 14, 280),
      glyph(middle[row]!, 335, 480 - row * 14, 280),
      glyph(`${10 + row}`, 700, 480 - row * 14, 20),
      glyph(`${20 + row}`, 800, 480 - row * 14, 20),
    );
    const output = await extract(glyphs);
    expect(output).toContain(left.join("\n"));
    expect(output).toContain(middle.join("\n"));
    expect(output.indexOf("10")).toBeGreaterThan(output.indexOf("Middle third"));
  });

  it(`keeps inset table headings and wide sidebar text out of prose (retained=${retained})`, async () => {
    const glyphs: PdfPlacedGlyph[] = [];
    const left = ["Left first", "Left second", "Left third", "Left fourth"];
    const middle = ["Middle first", "Middle second", "Middle third", "Middle fourth"];
    for (let row = 0; row < 4; row++) {
      glyphs.push(glyph(left[row]!, 27, 480 - row * 14, 280), glyph(middle[row]!, 335, 480 - row * 14, 280));
    }
    glyphs.push(glyph("2026e", 850, 477, 28), glyph("2027e", 890, 477, 28),
      glyph("12.2", 853, 463, 16), glyph("12.7", 896, 463, 16),
      glyph("3.8%", 851, 449, 22), glyph("3.8%", 893, 449, 22),
      glyph("Sidebar outlook spans the table", 670, 435, 250), glyph("and continues below it.", 670, 421, 200));
    const output = await extract(glyphs);
    expect(output).toContain(left.join("\n"));
    expect(output).toContain(middle.join("\n"));
    for (const text of ["2026e", "2027e", "12.2", "12.7", "Sidebar outlook spans the table"]) {
      expect(output.indexOf(text)).toBeGreaterThan(output.indexOf("Middle fourth"));
    }
  });

  it(`does not dehyphenate a spanning line into an unrelated column (retained=${retained})`, async () => {
    for (const [end, next] of [["2026-", "thanks to growth"], ["10-", "increased earnings"]] as const) {
      const output = await extract([glyph(`Forecast ${end}`, 335, 480, 280), glyph(next, 27, 466, 280)]);
      expect(output).toContain(end);
      expect(output).not.toContain(end.slice(0, -1) + next);
    }
  });

  it(`separates columns below a centered title (retained=${retained})`, async () => {
    const glyphs = [glyph("Title", 250, 750, 80), glyph("Left first", 72, 720, 80),
      glyph("Right first", 330, 720, 80), glyph("Left second", 72, 706, 80), glyph("Right second", 330, 706, 80)];
    expect(await extract(glyphs, 612)).toBe("Title\nLeft first\nLeft second\n\nRight first\nRight second");
  });

  it(`keeps a multiline article heading above lower columns (retained=${retained})`, async () => {
    const glyphs = [glyph("RESEARCH ARTICLE", 200, 690, 100)];
    for (let row = 0; row < 3; row++) glyphs.push({
      ...glyph(`Title ${row + 1}`, 200, 668 - row * 22.5, 300), fontSize: 18,
    });
    for (let row = 0; row < 2; row++) glyphs.push(
      glyph(`Sidebar ${row + 1}`, 36, 400 - row * 12, 100),
      glyph(`Body ${row + 1}`, 200, 400 - row * 12, 300),
    );
    expect((await extract(glyphs, 612)).split("\n").filter(Boolean)).toEqual([
      "RESEARCH ARTICLE", "Title 1", "Title 2", "Title 3",
      "Sidebar 1", "Sidebar 2", "Body 1", "Body 2",
    ]);
  });

  it(`keeps tagged LaTeX contents entries together (retained=${retained})`, async () => {
    const document = PdfDocument.load(new Uint8Array(readFileSync(new URL("../fixtures/pdfjs-tagged-toc.pdf", import.meta.url))));
    const page = document.getPage(0).getDisplayList();
    const output = await extract(page.glyphs, page.width);
    expect(output).toContain("2.1 Mathematics . . . . . . . . . . . . .");
    expect(output).toContain("Theorems . . . . . . . . . . . . . . .");
  });

  it(`keeps compact result tables in row order (retained=${retained})`, async () => {
    const rows = [["Region", "LL Events", "Fraction"], ["No Cuts", "1413", "0.058"], ["LL-Enhanced", "43", "0.257"]];
    const glyphs = [glyph("Prose before the table", 27, 510, 650)];
    for (const [row, cells] of rows.entries()) for (const [column, text] of cells.entries()) {
      glyphs.push(glyph(text, 27 + column * 220, 480 - row * 14, 90));
    }
    glyphs.push(glyph("Prose after the table", 27, 430, 650));
    expect((await extract(glyphs)).split("\n").filter(Boolean)).toEqual([
      "Prose before the table", ...rows.flat(), "Prose after the table",
    ]);
  });

  it(`keeps offset column paragraphs together across a one-sided blank band (retained=${retained})`, async () => {
    const glyphs = [glyph("Left heading", 27, 510, 200)];
    for (let row = 0; row < 3; row++) {
      glyphs.push(glyph(`Left body ${row}`, 27, 330 - row * 14, 280),
        glyph(`Right first ${row}`, 335, 510 - row * 14, 280),
        glyph(`Right second ${row}`, 335, 400 - row * 14, 280));
    }
    expect((await extract(glyphs)).split("\n").filter(Boolean)).toEqual([
      "Left heading", "Left body 0", "Left body 1", "Left body 2",
      "Right first 0", "Right first 1", "Right first 2",
      "Right second 0", "Right second 1", "Right second 2",
    ]);
  });

  it(`keeps sparse asymmetric rows in geometric order (retained=${retained})`, async () => {
    const glyphs: PdfPlacedGlyph[] = [];
    for (let row = 0; row < 3; row++) for (const x of [27, 335, 670]) glyphs.push(glyph(`${x}:${row}`, x, 480 - row * 20, 50));
    expect((await extract(glyphs)).split("\n").filter(Boolean)).toEqual(glyphs.map(g => g.unicode));
  });
}
