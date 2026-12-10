import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { extractPageFromDisplayList, formatExtractedPageText } from "./text.js";
import type { PdfPlacedGlyph } from "../ast.js";
import { PdfTextGlyphOrder } from "./text-glyphs.js";

// PDFium testing/resources/hebrew_mirrored.pdf, a84323421e94f484faca52dd9d027934eba42ab8.
for (const variant of ["reflected", "rotate180", "identity", "align-left"]) {
  for (const mode of ["logical", "bbox", "layout", "raw"] as const) {
    it(`reads the upper line before the lower transformed line (${variant}, ${mode})`, async () => {
      const document = PdfDocument.load(new Uint8Array(readFileSync(new URL("../fixtures/orientation-hebrew.pdf", import.meta.url))));
      const source = document.getPage(0);
      if (variant !== "reflected") {
        const matrix = variant === "identity" ? "1 0 0 1" : variant === "rotate180" ? "-1 0 0 -1" : "-1 0 0 1";
        source.setRawContentStream(`BT /F1 12 Tf ${variant === "align-left" ? 40 : 150} 160 Td [<01>2<02>2<03>-4<02>2<04>5<05>] TJ ET
BT 0 100 Td ${matrix} 50 40 Tm [<01>5<05>] TJ ET`);
      }
      const display = source.getDisplayList();
      const page = extractPageFromDisplayList(display, { mode });
      const lines = page.blocks.flatMap(block => block.lines);
      expect(lines).toHaveLength(2);
      if (mode !== "layout") expect(lines[0]!.bbox[1]).toBeGreaterThan(lines[1]!.bbox[3]);
      if (mode !== "bbox") {
        expect(formatExtractedPageText(page, { mode }).trimStart().startsWith("\u202bבנימין\u202c")).toBe(true);
      }
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      const index = await PdfRawTextIndex.create(display.glyphs, { fs: fs, directory: "/scratch" }, { mode, pageWidth: display.width });
      try {
        const bounds: number[] = [];
        for await (const block of index.blocks()) for await (const line of block.lines()) bounds.push(line.bbox[1]);
        expect(bounds).toEqual(lines.map(line => line.bbox[1]));
        if (mode === "layout") {
          let output = "";
          for await (const chunk of index.layoutText()) output += chunk;
          expect(output).toBe(formatExtractedPageText(page, { mode }));
        }
      } finally { await index.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    });
  }
}

it("keeps overlapping orientation columns together with consistent three-pool precedence", () => {
  const geometry: Pick<PdfPlacedGlyph, "unicode" | "bbox" | "matrix">[] = [
    { unicode: "upper", bbox: [200, 100, 220, 110], matrix: [1, 0, 0, 1, 200, 100] },
    { unicode: "lower", bbox: [0, 0, 20, 10], matrix: [-1, 0, 0, -1, 20, 0] },
    { unicode: "column", bbox: [100, 0, 110, 110], matrix: [0, 1, -1, 0, 100, 0] },
  ];
  const glyphs: PdfPlacedGlyph[] = geometry.map(g => ({ ...g, charCode: 65, baselineY: g.matrix[5], advanceWidth: 20,
    fontSize: 10, fontName: "Helvetica", color: { r: 0, g: 0, b: 0 } }));
  for (const permutation of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const order = new PdfTextGlyphOrder();
    const input = permutation.map(i => glyphs[i]!);
    for (const glyph of input) order.observe(glyph);
    expect(input.sort((a, b) => order.compare(a, b)).map(g => g.unicode)).toEqual(["column", "upper", "lower"]);
  }
});
