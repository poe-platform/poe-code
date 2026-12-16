import { expect, test } from "vitest";
import { PdfDocument } from "../document.js";
import { formatExtractedPageText } from "./text.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { streamRawTextChunks } from "./raw-text-stream.js";
import { streamLogicalTextChunks } from "./logical-text-stream.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { PdfLinkAnnotation } from "../ast.js";

for (const mode of ["raw", "logical", "layout"] as const) for (const retained of [false, true]) for (const scenario of ["separate", "wrapped", "adjacent", "fixed", "controls"]) {
  if (scenario === "fixed" && mode !== "layout") continue;
  test(`inline annotation boundaries (${mode}, retained=${retained}, ${scenario})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([300, 200]);
    page.drawText(scenario === "wrapped" ? "first link" : "first link tail", { x: 10, y: 160, size: 10, font: "Courier" });
    page.drawText("second link", { x: 10, y: 145, size: 10, font: "Courier" });
    page.drawText("https://example.test/", { x: 10, y: 130, size: 10, font: "Courier" });
    const inlineLinks: PdfLinkAnnotation[] = [
      { rect: [9, 158, 71, 169], uri: "https://example.test/" },
      { rect: [9, 143, 77, 154], uri: "https://example.test/" },
      { rect: [200, 20, 250, 30], uri: "https://unlinked.test/" }
    ];
    if (scenario === "wrapped") inlineLinks.splice(0, 2, { rect: [9, 143, 77, 169], uri: "https://example.test/" });
    if (scenario === "adjacent") inlineLinks.splice(0, 1, { rect: [9, 158, 41, 169], uri: "https://example.test/" }, { rect: [45, 158, 71, 169], uri: "https://example.test/" });
    if (scenario === "controls") inlineLinks[0] = { ...inlineLinks[0]!, uri: "https://example.test/\n\t\u001b" };
    const options = { mode, inlineLinks, rejoinHyphens: false, ...(scenario === "fixed" ? { fixedPitch: 6 } : {}) };
    let actual = "";
    if (!retained) actual = formatExtractedPageText(page.extractPage({ mode }), options);
    else {
      const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" };
      const display = page.getDisplayList();
      const index = mode === "raw" ? undefined : await PdfRawTextIndex.create(display.glyphs, storage, { mode });
      try {
        const stream = mode === "raw" ? streamRawTextChunks(display.glyphs, storage, options) : mode === "layout" ? index!.layoutText(options) : streamLogicalTextChunks(index!, options);
        for await (const part of stream) actual += typeof part === "string" ? part : new TextDecoder().decode(part);
      } finally { await index?.close(); }
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    }
    const uri = scenario === "controls" ? "https://example.test/?\t?" : "https://example.test/";
    const first = scenario === "wrapped" ? `first link${mode === "layout" ? ` [${uri}]` : ""}`
      : scenario === "adjacent" ? mode === "raw" ? `first [${uri}] link [${uri}] tail` : `first link tail [${uri}] [${uri}]`
      : mode === "raw" ? `first link [${uri}] tail` : `first link tail [${uri}]`;
    expect(actual).toBe([first, "second link [https://example.test/]", "https://example.test/"].map(line => scenario === "fixed" ? "  " + line : line).join("\n"));
  });
}
