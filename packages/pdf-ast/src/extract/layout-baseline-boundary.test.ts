import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfRawTextIndex } from "./raw-text-index.js";

const equalSizeCases = [-8, -7.99, -7.5, 0, 7, 7.2, 7.2001, 7.2009, 7.2011, 7.21, 7.3, 7.5, 7.9, 7.99, 8, 10, 12, 22.8].map(delta => ({ delta, left: 16, right: 16, joined: Math.abs(delta) < 8 }));
const mixedSizeCases = [
  { left: 16, right: 8, delta: 4, joined: true },
  { left: 8, right: 16, delta: 4, joined: true },
  // Helvetica has a lower top edge than the Georgia control at this offset.
  { left: 32, right: 16, delta: 12, joined: false },
  { left: 16, right: 8, delta: 3.99, joined: true },
  { left: 16, right: 8, delta: 7.5, joined: false },
  { left: 16, right: 8, delta: 8, joined: false },
  { left: 16, right: 32, delta: 7.5, joined: true },
  { left: 32, right: 16, delta: 7.5, joined: true },
  { left: 16, right: 16, delta: 7.9999, joined: true },
  { left: 16, right: 16, delta: 8.0001, joined: false },
];
for (const { delta, left, right, joined } of [...equalSizeCases, ...mixedSizeCases]) {
  for (const reversed of [false, true]) it(`groups layout columns at delta=${delta}, sizes=${left}/${right}, reversed=${reversed}`, async () => {
    const document = PdfDocument.create(), page = document.addPage([792, 612]);
    const lines = [
      { text: "tudin line", x: 50, y: 320.5078, size: left },
      { text: "tas line", x: 533, y: 320.5078 + delta, size: right },
    ];
    for (const line of reversed ? lines.reverse() : lines) page.drawText(line.text, line);
    const expected = joined ? "tudin line   tas line" : delta < 0 ? "tudin line\n             tas line" : "             tas line\ntudin line";
    expect(page.extractText({ mode: "layout" })).toBe(expected);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const index = await PdfRawTextIndex.create(page.evaluateDisplayList().glyphs, { fs: fs, directory: "/scratch" }, { mode: "layout", pageWidth: 792 });
    try {
      let text = "";
      for await (const part of index.layoutText()) text += part;
      expect(text).toBe(expected);
    } finally { await index.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
