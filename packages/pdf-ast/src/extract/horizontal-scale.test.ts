import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { formatExtractedPageText } from "./text.js";

for (const scale of [25, 50, 75, 100, 150]) {
  for (const retained of [false, true]) {
    it(`preserves a three-point word gap at ${scale}% horizontal scale (retained=${retained})`, async () => {
      const document = PdfDocument.create(), page = document.addPage([216, 144]);
      page.drawText("TOTAL", { x: 20, y: 100, size: 12 });
      // Helvetica TOTAL is 3223 units; position DUE three points after its scaled end.
      const secondX = 20 + 38.676 * scale / 100 + 3;
      page.setRawContentStream(`BT /F1 12 Tf ${scale} Tz 1 0 0 1 20 100 Tm (TOTAL) Tj 1 0 0 1 ${secondX} 100 Tm (DUE) Tj ET`);
      const bytes = document.save();
      if (!retained) {
        const loaded = PdfDocument.load(bytes).getPage(0);
        expect(formatExtractedPageText(loaded.extractPage({ mode: "layout" }), { mode: "layout" })).toBe("TOTAL DUE");
        const glyphs = loaded.evaluateDisplayList().glyphs;
        const last = glyphs[4]!, next = glyphs[5]!;
        expect(last.unicode).toBe("L");
        expect(last.advanceWidth).toBeCloseTo(6.672 * scale / 100, 6);
        expect(last.bbox[2]).toBeCloseTo(secondX - 3, 6);
        expect(next.bbox[0] - last.bbox[2]).toBeCloseTo(3, 6);
      } else {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/input.pdf", bytes);
        const storage = { fs, directory: "/scratch" };
        const source = await PdfFileSource.open(fs, "/input.pdf");
        const retainedDocument = await PdfRetainedDocument.open(source, storage);
        try {
          const retainedPage = (await retainedDocument.pages().next()).value!;
          let text = "";
          for await (const chunk of retainedPage.streamLayoutText(storage)) text += new TextDecoder().decode(chunk);
          expect(text).toBe("TOTAL DUE");
        } finally {
          await retainedDocument.close();
          await source.close();
          expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
          await fs.destroy();
        }
      }
    });
  }
}

for (const scale of [-150, -100, -50, -25, 0, 25, 50, 100, 150]) {
  for (const [name, matrix, start, end, normalMin, normalMax] of [
    ["horizontal", [1, 0, 0, 1], [0, 0], [1, 0], [0, -2.484], [0, 8.616]],
    ["rotation", [0, 1, -1, 0], [0, 0], [0, 1], [-8.616, 0], [2.484, 0]],
    ["opposite rotation", [0, -1, 1, 0], [0, -1], [0, 0], [-2.484, 0], [8.616, 0]],
    ["reflection", [-1, 0, 0, 1], [-1, 0], [0, 0], [0, -2.484], [0, 8.616]],
    ["scaled rotation", [0, 1, -2, 0], [0, 0], [0, 1], [-17.232, 0], [4.968, 0]],
  ] as const) {
    it(`scales glyph bounds along the baseline at ${scale}% (${name})`, () => {
      const document = PdfDocument.create(), page = document.addPage([216, 144]);
      page.drawText("A", { x: 50, y: 50, size: 12 });
      page.setRawContentStream(`BT /F1 12 Tf ${scale} Tz ${matrix.join(" ")} 50 50 Tm (A) Tj ET`);
      const glyph = page.evaluateDisplayList().glyphs[0]!;
      const width = 8.004 * scale / 100;
      expect(glyph.advanceWidth).toBeCloseTo(Math.abs(width), 6);
      expect(glyph.fontSize).toBe(12);
      expect(glyph.matrix).toEqual([...matrix, 50, 50]);
      const [min, max] = scale < 0 ? [end, start] : [start, end];
      const expected = [50 + min[0] * width + normalMin[0], 50 + min[1] * width + normalMin[1],
        50 + max[0] * width + normalMax[0], 50 + max[1] * width + normalMax[1]];
      expected.forEach((value, index) => expect(glyph.bbox[index]).toBeCloseTo(value, 6));
    });
  }
}
