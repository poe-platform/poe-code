import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { streamLogicalTextChunks } from "./logical-text-stream.js";
import { extractPageFromDisplayList, formatExtractedPageText } from "./text.js";

// Two Helvetica cells: the first date's 20 trailing spaces extend into the
// second date. Clipping must not be necessary to keep their text separate.
const source = readFileSync(new URL("../fixtures/table-cell-spaces.pdf", import.meta.url));

for (const control of ["padded-clipped", "unpadded-clipped", "padded-unclipped", "single"] as const) {
  for (const mode of ["logical", "layout", "bbox"] as const) for (const retained of [false, true]) {
    it(`keeps table dates intact (${control}, ${mode}, retained=${retained})`, async () => {
      const page = PdfDocument.load(source).getPage(0);
      if (control !== "padded-clipped") {
        const first = control === "single" ? "" : `q ${control === "unpadded-clipped" ? "95.88 480.82 67.344 13.2 re W* n" : ""} BT /F2 10.44 Tf 1 0 0 1 97.8 483.82 Tm [(0)4(3)4(/2)6(5)4(/2)6(0)4(1)4(6)${control === "unpadded-clipped" ? "" : "4(  )".repeat(10)}] TJ ET Q`;
        page.setRawContentStream(`${first}\nq 163.22 480.82 69.72 13.2 re W* n BT /F2 10.44 Tf 1 0 0 1 165.14 483.82 Tm [(0)4(7)4(/0)6(1)4(/2)6(0)4(1)4(5)] TJ ET Q`);
      }
      const display = page.getDisplayList(), options = { mode };
      const expected = control === "single" ? ["07/01/2015"] : ["03/25/2016", "07/01/2015"];
      let output = "";
      if (!retained) {
        const extracted = extractPageFromDisplayList(display, options);
        expect(extracted.blocks.flatMap(b => b.lines.flatMap(l => l.words.map(w => w.text)))).toEqual(expected);
        output = formatExtractedPageText(extracted, options);
      } else {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        const index = await PdfRawTextIndex.create(display.glyphs, { fs, directory: "/scratch" }, { ...options, maxWorkingBytes: 5 * defaultStorageCacheBytes + 344064 });
        try {
          const words: string[] = [];
          for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) {
            let text = "";
            for await (const part of word.text()) text += part;
            words.push(text);
          }
          expect(words).toEqual(expected);
          if (mode === "layout") for await (const part of index.layoutText()) output += part;
          else if (mode === "logical") {
            const decoder = new TextDecoder();
            for await (const part of streamLogicalTextChunks(index)) output += decoder.decode(part, { stream: true });
            output += decoder.decode();
          }
        } finally { await index.close(); }
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      }
      if (mode !== "bbox") expect(output.trim().split(/\s+/u)).toEqual(expected);
    });
  }
}
