import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

it.each(["empty", "empty-state", "compressed-empty", "comment", "comment-state", "missing", "missing-state"])(
  "preserves intentionally blank retained annotation appearances (%s)", async mode => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    page.drawText("PAGE", { x: 10, y: 150 });
    const annotation = cosDict({
      Subtype: cosName("Stamp"), Contents: cosString("FALLBACK"),
      Rect: cosArray([10, 10, 110, 30].map(value => cosNumber(value))),
    });
    if (mode !== "missing") {
      const appearance = doc.cos.allocateObject(cosStream(Buffer.from(mode.startsWith("comment") ? "% intentionally blank" : ""), {
        compress: mode === "compressed-empty",
        dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 100, 20].map(value => cosNumber(value))) }),
      }));
      const selected = mode.endsWith("state");
      dictSet(annotation, "AP", cosDict({ N: selected ? cosDict({ Blank: appearance }) : appearance }));
      if (selected) dictSet(annotation, "AS", cosName(mode === "missing-state" ? "Absent" : "Blank"));
    }
    dictSet(page.dict, "Annots", cosArray([doc.cos.allocateObject(annotation)]));
    const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/scratch" };
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", doc.save());
    const source = await PdfFileSource.open(fs, "/input.pdf");
    const document = await PdfRetainedDocument.open(source, storage);
    try {
      const edited = await editRetainedDocument(document, storage, { flattenAnnotations: "all" });
      try {
        const chunks: Uint8Array[] = [];
        for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
        const flattened = PdfDocument.load(Buffer.concat(chunks));
        expect(dictGet(flattened.getPage(0).dict, "Annots")).toBeUndefined();
        const text = flattened.extractText();
        expect(text).toContain("PAGE");
        expect(text.includes("FALLBACK")).toBe(mode === "missing");
        if (mode === "empty" || mode === "empty-state" || mode === "compressed-empty") {
          expect(flattened.getPage(0).getRawContentStream()).toEqual(page.getRawContentStream());
        }
      } finally { await edited.close(); }
    } finally { await document.close(); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
);
