import { expect, it } from "vitest";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { extractPageFromDisplayList } from "./text.js";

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
    const buffered = extractPageFromDisplayList(display, { mode }).blocks.flatMap(b => b.lines.map(l => l.text));
    const fs = createMemoryFileSystem(); await fs.mkdir("/scratch");
    const index = await PdfRawTextIndex.create(display.glyphs, { fs, directory: "/scratch" }, { mode });
    try {
      const retained: string[] = [];
      for await (const block of index.blocks()) for await (const line of block.lines()) {
        const words: string[] = [];
        for await (const word of line.words()) {
          let text = ""; for await (const part of word.text()) text += part; words.push(text);
        }
        retained.push(words.join(" "));
      }
      for (const lines of [buffered, retained]) {
        for (const reference of references) expect(lines.some(line => line.includes(reference))).toBe(true);
        expect(lines.some(line => line.includes("A"))).toBe(true);
        expect(lines).toContain("Body1");
      }
    } finally { await index.close(); }
    expect(await fs.readdir("/scratch")).toEqual([]);
  });
}
