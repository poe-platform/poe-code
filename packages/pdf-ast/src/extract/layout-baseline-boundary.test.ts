import { expect, it } from "vitest";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfRawTextIndex } from "./raw-text-index.js";

for (const delta of [-8, -7.99, -7.5, 0, 7, 7.2, 7.2001, 7.2009, 7.2011, 7.21, 7.3, 7.5, 7.9, 7.99, 8, 10, 12, 22.8]) {
  for (const reversed of [false, true]) it(`groups layout columns at delta=${delta}, reversed=${reversed}`, async () => {
    const document = PdfDocument.create(), page = document.addPage([792, 612]);
    const lines = [
      { text: "tudin line", x: 50, y: 320.5078 },
      { text: "tas line", x: 533, y: 320.5078 + delta },
    ];
    for (const line of reversed ? lines.reverse() : lines) page.drawText(line.text, { ...line, size: 16 });
    const expected = Math.abs(delta) < 8 ? "tudin line   tas line" : delta < 0 ? "tudin line\n             tas line" : "             tas line\ntudin line";
    expect(page.extractText({ mode: "layout" })).toBe(expected);
    const fs = createMemoryFileSystem(); await fs.mkdir("/scratch");
    const index = await PdfRawTextIndex.create(page.evaluateDisplayList().glyphs, { fs, directory: "/scratch" }, { mode: "layout", pageWidth: 792 });
    try {
      let text = "";
      for await (const part of index.layoutText()) text += part;
      expect(text).toBe(expected);
    } finally { await index.close(); }
    expect(await fs.readdir("/scratch")).toEqual([]);
  });
}
