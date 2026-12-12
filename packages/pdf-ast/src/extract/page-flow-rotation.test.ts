import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { cosArray, cosNumber, cosDict, cosName, dictSet } from "../ast.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { extractPageFromDisplayList, formatExtractedPageText } from "./text.js";
import { streamLogicalTextChunks } from "./logical-text-stream.js";
import { transformTextGlyph } from "./text-glyphs.js";

const rotations = [
  [0, [1, 0, 0, 1, 100, 100]],
  [90, [0, -1, 1, 0, 100, 100]],
  [180, [-1, 0, 0, -1, 100, 100]],
  [270, [0, 1, -1, 0, 100, 100]],
] as const;

it("keeps diagonal fragments in separate logical flows", async () => {
  const document = PdfDocument.create(), page = document.addPage([300, 200]);
  page.drawText("keep horizontal", { x: 20, y: 150, size: 12 });
  page.drawText("drop diagonal", { x: 20, y: 80, size: 12, rotateRadians: Math.PI / 4 });
  const display = PdfDocument.load(document.save()).getPage(0).getDisplayList();
  const expected = "dr\n\nop\n\ndi\n\nag\n\non\n\nal\n\nkeep horizontal";
  expect(formatExtractedPageText(extractPageFromDisplayList(display))).toBe(expected);

  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const index = await PdfRawTextIndex.create(display.glyphs, { fs, directory: "/scratch" }, { mode: "logical", pageWidth: display.width });
  try {
    let result = "";
    for await (const chunk of streamLogicalTextChunks(index)) result += new TextDecoder().decode(chunk);
    expect(result).toBe(expected);
  } finally { await index.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

// Include content transforms that cancel page rotation, leaving displayed text upright.
// Adjacent-line expectations match Poppler in all displayed directions.
// Large gaps preserve existing paragraph order (Poppler reverses distant upward runs).
// Raw extraction retains one newline for every writing direction.
for (const [rotation, textTransform] of rotations) {
  for (const matrix of ["1 0 0 1", "0 1 -1 0", "-1 0 0 -1", "0 -1 1 0"]) {
    for (const gap of [12, 50]) it(`keeps ${gap}pt spacing with page rotation ${rotation} separate from content rotation ${matrix}`, async () => {
      const document = PdfDocument.create(), page = document.addPage([200, 200]);
      dictSet(page.pageDict, "MediaBox", cosArray([-100, -100, 100, 100].map(value => cosNumber(value))));
      page.setRotation(rotation);
      const font = document.cos.allocateObject(cosDict({
        Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
      }));
      dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: font }) }));
      page.setRawContentStream(`q ${matrix} 0 0 cm BT /F1 10 Tf 0 0 Td (FIRST WORD) Tj 0 -${gap} Td (SECOND LINE) Tj 0 ${gap + 120} Td (OUTSIDE) Tj ET Q`);
      const display = PdfDocument.load(document.save()).getPage(0).getDisplayList();
      const options = { textTransform, pageBounds: [0, 0, 200, 200] as const, mode: "logical" as const };
      const expected = gap === 12 ? "FIRST WORD\nSECOND LINE" : "FIRST WORD\n\nSECOND LINE";
      expect(formatExtractedPageText(extractPageFromDisplayList(display, options), { mode: "logical" })).toBe(expected);
      const raw = { ...options, mode: "raw" as const };
      expect(formatExtractedPageText(extractPageFromDisplayList(display, raw), raw)).toBe("FIRST WORD\nSECOND LINE");

      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      const index = await PdfRawTextIndex.create(display.glyphs.map(glyph => transformTextGlyph(glyph, textTransform)), { fs, directory: "/scratch" }, { ...options, pageWidth: display.width });
      try {
        let result = "";
        for await (const chunk of streamLogicalTextChunks(index)) result += new TextDecoder().decode(chunk);
        expect(result).toBe(expected);
      } finally { await index.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    });
  }
}
