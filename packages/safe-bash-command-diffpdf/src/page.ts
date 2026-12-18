import { PagedStorage } from "@poe-code/safe-fs/storage";
import type { PdfIndexStorage, PdfMemoryBudget, PdfPlacedGlyph, PdfRetainedPage } from "@poe-code/pdf-ast";

export async function extractLines(page: PdfRetainedPage, storage: PdfIndexStorage, signal: AbortSignal, memory?: PdfMemoryBudget) {
  const { extractPageFromDisplayList } = await import("@poe-code/pdf-ast");
  const paths = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal, ...(memory ? { memoryBudget: memory } : {}) });
  try {
    const glyphs: PdfPlacedGlyph[] = [];
    // The reader admits decoding and evaluation scratch before producing a glyph.
    // Admit retained glyphs and subsequent grouping before growing either tree.
    for await (const event of page.evaluateSteps(storage, {
      signal, skipImages: true, skipGlyphOutlines: true, pathStorage: paths,
      ...(memory ? { onAllocation: (bytes: number) => memory.reserve(bytes) } : {}),
    })) {
      if (event.insideSoftMask || event.operation.kind !== "glyph") continue;
      const glyph = event.operation.value;
      memory?.reserve(2048 + (glyph.unicode.length + glyph.fontName.length) * 32);
      glyphs.push(glyph);
    }
    const { mediaBox } = await page.attributes();
    return extractPageFromDisplayList({
      pageIndex: page.index, width: Math.abs(mediaBox[2] - mediaBox[0]), height: Math.abs(mediaBox[3] - mediaBox[1]),
      rotation: 0, glyphs, paths: [], images: [], operations: [], annotations: [],
    }).blocks.flatMap(block => block.lines);
  } finally { await paths.close(); }
}
