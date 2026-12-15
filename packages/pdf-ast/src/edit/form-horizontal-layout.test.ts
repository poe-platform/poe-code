import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "../ast.js";
import { setDocumentFormField } from "./forms.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

for (const retained of [false, true]) for (const alignment of [0, 1, 2]) {
  it.each([
    { text: "WWWW", size: 48, units: 3776 },
    { text: "WWWW", size: 52.9, units: 3776 },
    { text: "iiii", size: 48, units: 888 },
    { text: "WiWi", size: 24, units: 2332 },
    { text: "WiWi", size: 12, units: 2332 },
    { text: "Wi", size: 24, units: 1200, custom: true },
    { text: "Wi", size: 24, units: 1166, differences: true },
    { text: "WWWW", size: 24, units: 3776, comb: true },
    { text: "WiWi", size: 24, units: 2332, comb: true },
    { text: "Wi", size: 24, units: 1200, comb: true, custom: true },
  ])(`aligns $text at $size points (retained=${retained}, Q=${alignment})`, async ({ text, size, units, custom, differences, comb }) => {
    const doc = PdfDocument.create(), page = doc.addPage([260, 180]); doc.addPage([260, 180]);
    const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
      Encoding: custom || differences ? cosDict({ BaseEncoding: cosName("WinAnsiEncoding"), Differences: cosArray([cosNumber(40), cosName("W"), cosName("i"), cosNumber(87), cosName(".notdef"), cosNumber(105), cosName(".notdef")]) }) : cosName("WinAnsiEncoding"),
      ...(custom ? { FirstChar: cosNumber(40), LastChar: cosNumber(41), Widths: doc.cos.allocateObject(cosArray([cosNumber(1000), cosNumber(200)])) } : {}) }));
    const field = doc.cos.allocateObject(cosDict({ T: cosString("field"), FT: cosName("Tx"), Subtype: cosName("Widget"), Q: cosNumber(alignment),
      Rect: cosArray([30, 80, 230, 150].map(v => cosNumber(v))), ...(comb ? { Ff: cosNumber(1 << 24), MaxLen: cosNumber(4) } : {}) }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]), DA: cosString(`/Selected ${size} Tf`), DR: cosDict({ Font: cosDict({ Selected: font }) }) }));
    let output = doc;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in", doc.save());
      const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/in"), document = await PdfRetainedDocument.open(source, storage);
      try {
        const edited = await editRetainedDocument(document, storage, { formUpdates: [{ name: "field", value: text }] });
        try { const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk); output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks))); }
        finally { await edited.close(); }
      } finally { await document.close(); await source.close(); }
    } else setDocumentFormField(doc.cos, "field", text);
    const widget = output.cos.resolveDict(field)!;
    const normal = output.cos.resolve(dictGet(output.cos.resolveDict(dictGet(widget, "AP"))!, "N"));
    expect(normal?.kind).toBe("stream"); if (normal?.kind !== "stream") return;
    const content = new TextDecoder().decode(normal.rawBytes);
    if (comb) {
      for (let i = 0; i < text.length; i++) {
        const units = text[i] === "W" ? custom ? 1000 : 944 : custom ? 200 : 222;
        expect(content).toContain(`1 0 0 1 ${Number((i * 50 + (50 - units * size / 1000) / 2).toFixed(2))} `);
      }
    } else {
      const width = units * size / 1000;
      const x = alignment === 1 ? (200 - width) / 2 : alignment === 2 ? Math.max(0, 198 - width) : 2;
      const tokens = content.split(" ");
      expect(Number(tokens[tokens.indexOf("Td") - 2])).toBe(Number(x.toFixed(2)));
      if (alignment !== 0) expect(x + width).toBeLessThanOrEqual(200);
    }
    expect(output.getPageCount()).toBe(2);
    expect(output.getPage(1).evaluateDisplayList().glyphs).toHaveLength(0);
  });
}
