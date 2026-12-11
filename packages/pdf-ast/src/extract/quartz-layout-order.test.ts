import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { PdfDisplayList, PdfPlacedGlyph } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { extractPageFromDisplayList, formatExtractedPageText } from "./text.js";

const input = readFileSync(new URL("../fixtures/quartz-w9.pdf", import.meta.url));
// Poppler 24.02.0: pdftotext -layout quartz-w9.pdf -
const native = readFileSync(new URL("../fixtures/quartz-w9-layout.txt", import.meta.url), "utf8");
const instructions = [
  "New line 3b has been added to this form. A flow-through entity is",
  "required to complete this line to indicate that it has direct or indirect",
  "foreign partners, owners, or beneficiaries when it provides the Form W-9",
];

for (const retained of [false, true]) it(`preserves Quartz W-9 paragraph order and every word (retained=${retained})`, async () => {
  expect(createHash("sha256").update(input).digest("hex")).toBe("2507a2f18f2de8cbd738d1e6b718a4cf719096ae647238cf8fe381e4470d08d1");
  let text = "";
  if (!retained) text = PdfDocument.load(input).extractText({ mode: "layout" });
  else {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", input);
    const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
    const document = await PdfRetainedDocument.open(source, storage);
    try {
      for await (const page of document.pages()) {
        for await (const chunk of page.streamLayoutText(storage)) text += new TextDecoder().decode(chunk);
      }
      expect(input.equals(await readFuseFile(fs, "/input.pdf"))).toBe(true);
    } finally {
      await document.close(); await source.close();
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      await fs.destroy();
    }
  }
  const words = text.trim().split(/\s+/);
  expect(words).toHaveLength(933);
  expect(words.sort()).toEqual(native.trim().split(/\s+/).sort());
  const rows = text.split("\n"), positions = instructions.map(line => rows.findIndex(row => row.endsWith(line)));
  expect(positions.every(position => position >= 0)).toBe(true);
  expect(positions).toEqual([positions[0], positions[0]! + 1, positions[0]! + 2]);
  expect(rows[positions[0]!]).toContain("General Instructions");
});

// W-9 geometry: a 14pt heading's top edge precedes an 8pt paragraph whose
// baselines are 9pt apart. The first line is indented by 8pt.
for (const reversed of [false, true]) for (const fixedPitch of [undefined, 5]) {
  for (const retained of [false, true]) it(`keeps small paragraph lines beside a large heading (reversed=${reversed}, pitch=${fixedPitch}, retained=${retained})`, async () => {
    const glyphs: PdfPlacedGlyph[] = [
      { text: "Heading", x: 36, y: 171.971, size: 14, top: 185.621 },
      { text: "First line", x: 324.8, y: 176.255, size: 8, top: 183.871 },
      { text: "Second line", x: 316.8, y: 167.255, size: 8, top: 174.871 },
      { text: "Third line", x: 316.8, y: 158.255, size: 8, top: 165.871 },
    ].map(({ text, x, y, size, top }) => ({
      unicode: text, charCode: 65, bbox: [x, y - size * 0.214, x + 100, top], baselineY: y,
      advanceWidth: 100, matrix: [1, 0, 0, 1, x, y], fontSize: size, fontName: "Helvetica", color: { r: 0, g: 0, b: 0 },
    }));
    if (reversed) glyphs.reverse();
    const display: PdfDisplayList = { pageIndex: 0, width: 612, height: 792, rotation: 0, glyphs, paths: [], images: [], operations: [], annotations: [] };
    const options = { mode: "layout" as const, fixedPitch };
    let text = "";
    if (!retained) text = formatExtractedPageText(extractPageFromDisplayList(display, options), options);
    else {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      const index = await PdfRawTextIndex.create(glyphs, { fs, directory: "/scratch" }, options);
      try { for await (const chunk of index.layoutText(options)) text += chunk; }
      finally { await index.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      await fs.destroy();
    }
    expect(text.split("\n").map(row => row.trim().replace(/ +/g, " "))).toEqual(["Heading First line", "Second line", "Third line"]);
  });
}
