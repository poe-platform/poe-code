import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosDict, cosName, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { STANDARD_FONT_CFF_BASE64 } from "../fonts/standard-font-data.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { Type2Compiled } from "../vendor/pdfjs-fonts.mjs";
import { StoredFontWidths } from "../fonts/stored-widths.js";
import { readStoredPath } from "./stored-path.js";

it.each([
  { name: "reuses outlines across font switches", text: "/F1 12 Tf (AB) Tj /F2 12 Tf (AB) Tj ".repeat(4), glyphs: 16, compiles: 4 },
  { name: "shares reflected outlines", text: "/F1 12 Tf -1 0 0 1 100 20 Tm (ABA) Tj", glyphs: 3, compiles: 2 },
  { name: "shares collapsed outlines", text: "/F1 12 Tf 0 0 0 1 100 20 Tm (ABA) Tj", glyphs: 3, compiles: 2 },
  { name: "materializes rotated outlines", text: "/F1 12 Tf 0 1 -1 0 100 20 Tm (ABA) Tj", glyphs: 3, compiles: 2, placements: 3 },
  { name: "bounds descriptors across fonts to 128", text: ["F1", "F2"].map(font =>
    `/${font} 12 Tf <${Array.from({ length: 65 }, (_, i) => (i + 33).toString(16)).join("")}> Tj`
  ).join(" ") + " /F2 12 Tf <61> Tj /F1 12 Tf <213c> Tj", glyphs: 133, compiles: 131 }
])("$name while preserving each font's outline", async ({ text, glyphs, compiles, placements }) => {
  const document = PdfDocument.create(), page = document.addPage([200, 100]);
  const fonts = cosDict();
  for (const [name, base] of [["F1", "Helvetica"], ["F2", "Helvetica-Bold"]] as const) {
    const program = document.cos.allocateObject(cosStream(
      Uint8Array.from(atob(STANDARD_FONT_CFF_BASE64[base]), char => char.charCodeAt(0)),
      { dict: cosDict({ Subtype: cosName("Type1C") }) }
    ));
    dictSet(fonts, name, document.cos.allocateObject(cosDict({
      Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName(base),
      Encoding: cosName("WinAnsiEncoding"),
      FontDescriptor: cosDict({ Type: cosName("FontDescriptor"), FontName: cosName(base), FontFile3: program })
    })));
  }
  dictSet(page.pageDict, "Resources", cosDict({ Font: fonts }));
  page.setRawContentStream("BT 10 30 Td " + text + " ET");
  const expected = page.evaluateDisplayList().glyphs;
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", document.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const retained = await PdfRetainedDocument.open(source, storage);
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
  const compile = vi.spyOn(Type2Compiled.prototype, "glyphCommands");
  const widths = vi.spyOn(StoredFontWidths.prototype, "get");
  try {
    const selected = (await retained.pages().next()).value!;
    let index = 0;
    const positions = new Set<number>();
    for await (const event of selected.evaluateSteps(storage, { imageStorage: backing })) {
      if (event.operation.kind !== "glyph") continue;
      const path = event.operation.value.outline!.storedSegments!, segments = [];
      positions.add(path.position);
      for await (const segment of readStoredPath(path)) segments.push(segment);
      expect(segments).toEqual(expected[index++]!.outline!.segments);
    }
    expect(index).toBe(glyphs);
    expect(compile).toHaveBeenCalledTimes(compiles);
    expect(positions.size).toBe(placements ?? compiles);
    expect(widths).toHaveBeenCalledTimes(glyphs);
  } finally {
    compile.mockRestore(); widths.mockRestore();
    await backing.close(); await retained.close(); await source.close(); await fs.destroy();
  }
});
