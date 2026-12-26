import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { extractPageFromDisplayList, formatExtractedPageText } from "./text.js";
import { PdfRawTextIndex } from "./raw-text-index.js";

const bytes = readFileSync(new URL("../fixtures/fixed-columns.pdf", import.meta.url));
// Recorded Poppler 26.12 output: adjacent columns touch; occupied columns wrap.
for (const [fixedPitch, expected] of [
  [12, '  ColAColB\n\n  Left2\n      Right2\n\n\n\n  A<&>"Z'],
  [3, '       ColA            ColB\n\n       Left2           Right2\n\n\n\n       A<&>"Z'],
  [undefined, 'ColA     ColB\n\nLeft2    Right2\n\n\n\nA<&>"Z'],
] as const) {
  for (const retained of [false, true]) it(`places fixed columns (pitch=${fixedPitch}, retained=${retained})`, async () => {
    const display = PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
    const options = { mode: "layout" as const, fixedPitch };
    if (!retained) {
      expect(formatExtractedPageText(extractPageFromDisplayList(display, options), options)).toBe(expected);
      return;
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    const index = await PdfRawTextIndex.create(display.glyphs, { fs, directory: "/scratch" }, options);
    try {
      let output = "";
      for await (const chunk of index.layoutText(options)) output += chunk;
      expect(output).toBe(expected);
    } finally { await index.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
