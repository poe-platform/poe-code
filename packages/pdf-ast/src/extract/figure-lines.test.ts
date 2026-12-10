import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { streamRawTextChunks } from "./raw-text-stream.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { extractPageFromDisplayList, formatExtractedPageText } from "./text.js";

it("keeps a leading source space with its new line instead of the preceding baseline", () => {
  const document = PdfDocument.create(), page = document.addPage();
  page.drawText("Before", { x: 20, y: 60, size: 12 });
  page.drawText(" Name", { x: 20, y: 40, size: 12 });
  const extracted = extractPageFromDisplayList(page.getDisplayList(), { preserveSpaces: true });
  expect(extracted.blocks.flatMap(block => block.lines.map(line => line.text.trim()))).toEqual(["Before", "Name"]);
});

for (const size of [99.08, 9.908]) for (const mode of ["logical", "layout", "bbox"] as const) {
  it(`keeps reference lines beside a ${size}pt figure in buffered and retained ${mode}`, async () => {
    const document = PdfDocument.create(), page = document.addPage([612, 792]);
    page.drawText("A", { x: 150, y: 547.0955, size });
    const references = ["References", "[1] Taco Hoekwater. LuaTEX. TUGboat,", "28(3):312-313, 2007.", "[2] Don Knuth. Comments on quality in"];
    for (const [i, y] of [567.599, 545.768, 533.813, 513.888].entries()) {
      page.drawText(references[i]!, { x: 302, y, size: i === 0 ? 14.3462 : 9.96264 });
    }
    page.drawText("Body", { x: 302, y: 480, size: 12 });
    page.drawText("1", { x: 330, y: 485.52, size: 7.92 });
    const display = page.getDisplayList();
    const extracted = extractPageFromDisplayList(display, { mode });
    const buffered = extracted.blocks.flatMap(b => b.lines.map(l => l.text));
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const index = await PdfRawTextIndex.create(display.glyphs, { fs: fs, directory: "/scratch" }, { mode });
    try {
      const retained: string[] = [];
      for await (const block of index.blocks()) for await (const line of block.lines()) {
        const words: string[] = [];
        for await (const word of line.words()) {
          let text = ""; for await (const part of word.text()) text += part; words.push(text);
        }
        retained.push(words.join(" "));
      }
      if (mode === "layout") {
        let retainedLayout = "";
        for await (const chunk of index.layoutText()) retainedLayout += chunk;
        for (const text of [formatExtractedPageText(extracted, { mode }), retainedLayout]) {
          const rows = text.split("\n").map(line => line.trim());
          const referenceRows = references.map(reference => rows.findIndex(row => row.endsWith(reference)));
          expect(referenceRows.every(row => row >= 0)).toBe(true);
          expect(referenceRows).toEqual([...referenceRows].sort((a, b) => a - b));
          expect(new Set(referenceRows).size).toBe(references.length);
          for (const row of referenceRows) expect(references.filter(reference => rows[row]!.includes(reference))).toHaveLength(1);
          expect(rows).toContain("Body1");
        }
      }
      for (const lines of [buffered, retained]) {
        for (const reference of references) expect(lines.some(line => line.includes(reference))).toBe(true);
        expect(lines.some(line => line.includes("A"))).toBe(true);
        expect(lines).toContain("Body1");
      }
    } finally { await index.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}

for (const [size, lowerY] of [[32, 308], [16, 308], [0, 308], [32, 300]] as const) {
  for (const mode of ["logical", "layout", "bbox", "raw"] as const) {
    it(`keeps occupied right-column rows beside a ${size}pt label at ${lowerY} in ${mode}`, async () => {
      const document = PdfDocument.create(), page = document.addPage([792, 792]);
      if (size) page.drawText("tudin line", { x: 50, y: 320, size });
      page.drawText("tas line", { x: 533, y: 324, size: 16 });
      page.drawText("last line", { x: 533, y: lowerY, size: 16 });
      const display = page.getDisplayList();
      const extracted = extractPageFromDisplayList(display, { mode });
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      const index = await PdfRawTextIndex.create(display.glyphs, { fs: fs, directory: "/scratch" }, { mode });
      try {
        const retained: string[] = [];
        for await (const block of index.blocks()) for await (const line of block.lines()) {
          const words: string[] = [];
          for await (const word of line.words()) {
            let text = ""; for await (const part of word.text()) text += part; words.push(text);
          }
          retained.push(words.join(" "));
        }
        const buffered = extracted.blocks.flatMap(block => block.lines.map(line => line.text));
        for (const rows of [buffered, retained]) {
          expect(rows.some(row => row.endsWith("tas line"))).toBe(true);
          expect(rows).toContain("last line");
          expect(rows.findIndex(row => row.endsWith("tas line"))).toBeLessThan(rows.indexOf("last line"));
          if (size) expect(rows.some(row => row.includes("tudin line"))).toBe(true);
        }
        if (mode === "raw") {
          for (const crop of [undefined, [0, 0, 792, 792] as const]) {
            let text = "";
            for await (const chunk of streamRawTextChunks(display.glyphs, { fs: fs, directory: "/scratch" }, crop ? { crop } : {})) {
              text += new TextDecoder().decode(chunk);
            }
            const rows = text.split("\n").map(row => row.trim());
            expect(rows.some(row => row.endsWith("tas line"))).toBe(true);
            expect(rows).toContain("last line");
          }
        }
        if (mode === "layout") {
          let retainedLayout = "";
          for await (const chunk of index.layoutText()) retainedLayout += chunk;
          for (const text of [formatExtractedPageText(extracted, { mode }), retainedLayout]) {
            const rows = text.split("\n").map(row => row.trim());
            expect(rows.some(row => row.endsWith("tas line"))).toBe(true);
            expect(rows).toContain("last line");
          }
        }
      } finally { await index.close(); }
    });
  }
}
