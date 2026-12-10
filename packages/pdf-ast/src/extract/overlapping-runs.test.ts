import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { extractPageFromDisplayList, formatExtractedPageText } from "./text.js";
import { PdfRawTextIndex } from "./raw-text-index.js";

// qpdf 534fa9a3, qtest/qpdf/job-json-underlay-overlay-password.pdf (Apache-2.0).
for (const control of ["", "-kern300", "-kern300-single", "-kern100", "-duplicate"]) {
  const source = readFileSync(new URL(`../fixtures/overlapping-forms${control}.pdf`, import.meta.url));
  for (const mode of ["logical", "layout", "bbox"] as const) it(`preserves overlapping Form phrases${control} in ${mode}`, async () => {
    const display = PdfDocument.load(source).getPage(0).getDisplayList();
    const page = extractPageFromDisplayList(display, { mode });
    const buffered = mode === "bbox" ? page.blocks.flatMap(b => b.lines.map(l => l.text)).join("\n") : formatExtractedPageText(page, { mode });
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const index = await PdfRawTextIndex.create(display.glyphs, { fs: fs, directory: "/scratch" }, { mode });
    try {
      let retained = "";
      for await (const block of index.blocks()) for await (const line of block.lines()) {
        for await (const word of line.words()) { for await (const part of word.text()) retained += part; retained += " "; }
        retained += "\n";
      }
      for (const output of [buffered, retained]) for (const phrase of ["Potato", "Original page 4", "Page 7 - blue, 180"]) {
        const absent = control !== "" && phrase === "Original page 4"
          || control === "-kern300-single" && phrase !== "Potato";
        expect(output.split(phrase)).toHaveLength(absent ? 1 : 2);
      }
    } finally { await index.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
