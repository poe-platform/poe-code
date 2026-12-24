import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { formatExtractedPageText } from "./text.js";

// Recorded Poppler raw text, excluding its separately handled final newline/formfeed.
it.each([
  ["backward Tm", "200 60 Tm (ALPHA) Tj 1 0 0 1 20 60 Tm (BRAVO) Tj", "ALPHA\nBRAVO"],
  ["backward BT", "200 60 Tm (ALPHA) Tj ET BT /F1 10 Tf 1 0 0 1 20 60 Tm (BRAVO) Tj", "ALPHA\nBRAVO"],
  ["forward gap", "20 60 Tm (ALPHA) Tj 1 0 0 1 200 60 Tm (BRAVO) Tj", "ALPHA BRAVO"],
  ["adjacent Tj", "20 60 Tm (ALPHA) Tj (BRAVO) Tj", "ALPHABRAVO"],
  ["contiguous Tm", "20 60 Tm (ALPHA) Tj 1 0 0 1 50 60 Tm (BRAVO) Tj", "ALPHABRAVO"],
  ["negative kerning", "20 60 Tm [(ALPHA) 50 (BRAVO)] TJ", "ALPHABRAVO"],
  ["next baseline", "20 60 Tm (ALPHA) Tj 1 0 0 1 20 40 Tm (BRAVO) Tj", "ALPHA\nBRAVO"],
])("preserves raw draw boundaries: %s", async (name, content, expected) => {
  const document = PdfDocument.create(), page = document.addPage([300, 100]);
  page.drawText("", { x: 20, y: 60, size: 10, font: "Courier" });
  page.setRawContentStream(`BT /F1 10 Tf 1 0 0 1 ${content} ET`);
  const bytes = document.save(), loaded = PdfDocument.load(bytes).getPage(0);
  expect(formatExtractedPageText(loaded.extractPage({ mode: "raw" }), { mode: "raw" })).toBe(expected);
  const continuous = name === "next baseline" ? "ALPHA\nBRAVO" : "ALPHABRAVO";
  expect(formatExtractedPageText(loaded.extractPage({ mode: "raw", wordBreakThreshold: Infinity }), { mode: "raw" })).toBe(continuous);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", bytes);
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const retained = await PdfRetainedDocument.open(source, storage);
  try {
    const retainedPage = (await retained.pages().next()).value!;
    let continuousOutput = "";
    for await (const chunk of retainedPage.streamRawText(storage, { wordBreakThreshold: Infinity })) {
      continuousOutput += new TextDecoder().decode(chunk);
    }
    expect(continuousOutput).toBe(continuous);
    for (const crop of [undefined, [0, 0, 300, 100] as const]) {
      let output = "";
      for await (const chunk of retainedPage.streamRawText(storage, { ...(crop ? { crop } : {}), chunkBytes: 8 })) {
        output += new TextDecoder().decode(chunk);
      }
      expect(output).toBe(expected);
    }
    if (name.startsWith("backward")) {
      expect(formatExtractedPageText(loaded.extractPage({ mode: "layout" }), { mode: "layout" })).toBe("BRAVO   ALPHA");
      let output = "";
      for await (const chunk of retainedPage.streamRawText(storage, { crop: [0, 0, 100, 100] })) {
        output += new TextDecoder().decode(chunk);
      }
      expect(output).toBe("BRAVO");
    }
  } finally {
    await retained.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
});
