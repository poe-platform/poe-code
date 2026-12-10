import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosBool, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "../ast.js";
import { generateDocumentFormAppearances, setDocumentFormField } from "./forms.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

for (const retained of [false, true]) {
  it.each(["list", "combo", "top", "scroll", "multi", "duplicate", "empty", "fill", "clear", "unmatched", "inherited"])(`paints %s choice rows and selection (retained=${retained})`, async mode => {
    const doc = PdfDocument.create(), page = doc.addPage([160, 120]);
    const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier"), Encoding: cosName("WinAnsiEncoding") }));
    const options = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
    const field = cosDict({ T: cosString("list"), FT: cosName("Ch"), Ff: cosNumber(mode === "combo" ? 1 << 17 : mode === "multi" ? 1 << 21 : 0),
      Opt: cosArray(options.map((label, i) => cosArray([cosString(mode === "duplicate" ? "same" : String(i)), cosString(label)]))),
      ...(mode === "empty" ? {} : { V: mode === "multi" ? cosArray([cosString("1"), cosString("2")]) : cosString(mode === "duplicate" ? "same" : mode === "scroll" ? "7" : "2") }),
      ...((mode === "duplicate" || mode === "clear" || mode === "unmatched") ? { I: cosArray([cosNumber(2)]) } : {}),
      ...(mode === "top" || mode === "scroll" ? { TI: cosNumber(mode === "top" ? 2 : 0) } : {}),
      Subtype: cosName("Widget"), Rect: cosArray([20, 20, 140, 72].map(v => cosNumber(v))) });
    const fieldRef = doc.cos.allocateObject(field);
    dictSet(page.pageDict, "Annots", cosArray([fieldRef]));
    let rootField = fieldRef;
    if (mode === "inherited") {
      const parent = doc.cos.allocateObject(cosDict({ Kids: cosArray([fieldRef]) }));
      rootField = doc.cos.allocateObject(cosDict({ DA: cosString("/F4 10 Tf 0 g"), DR: cosDict({ Font: cosDict({ F4: font }) }), Kids: cosArray([parent]) }));
      dictSet(doc.cos.resolveDict(parent)!, "Parent", rootField); dictSet(field, "Parent", parent);
    }
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([rootField]), NeedAppearances: cosBool(true),
      ...(mode === "inherited" ? {} : { DA: cosString("/F4 10 Tf 0 g"), DR: cosDict({ Font: cosDict({ F4: font }) }) }) }));
    const input = doc.save();
    let output: PdfDocument;
    const update = mode === "fill" ? "5" : mode === "clear" ? "" : mode === "unmatched" ? "absent" : undefined;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input);
      const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
      try {
        const edited = await editRetainedDocument(document, storage, update === undefined ? { generateAppearances: true } : { formUpdates: [{ name: "list", value: update }] });
        try {
          const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
          output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
        } finally { await edited.close(); }
      } finally { await document.close(); await source.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else {
      output = PdfDocument.load(input);
      if (update === undefined) generateDocumentFormAppearances(output.cos); else setDocumentFormField(output.cos, "list", update);
    }
    const widget = output.cos.resolveDict(output.cos.resolveArray(dictGet(output.getPage(0).pageDict, "Annots"))!.items[0])!;
    const normal = output.cos.resolve(dictGet(output.cos.resolveDict(dictGet(widget, "AP"))!, "N"));
    expect(normal?.kind).toBe("stream"); if (normal?.kind !== "stream") return;
    const content = new TextDecoder().decode(normal.rawBytes);
    // Inspect the written AP, without asking the viewer to regenerate it after filling.
    const form = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"))!;
    dictSet(form, "NeedAppearances", cosBool(false));
    const display = output.getPage(0).evaluateDisplayList(), text = display.glyphs.map(g => g.unicode).join("");
    if (mode === "combo") {
      expect(text).toBe("three"); expect(content).not.toContain("re f"); return;
    }
    const expectedRows = mode === "scroll" ? ["seven", "eight"] : mode === "fill" ? ["five", "six", "seven", "eight"]
      : mode === "top" ? ["three", "four", "five", "six"] : mode === "multi" || mode === "empty" || mode === "clear" || mode === "unmatched" ? ["one", "two", "three", "four"] : ["two", "three", "four", "five"];
    expect(text).toBe(expectedRows.join(""));
    expect(new Set(display.glyphs.map(g => g.fontName))).toEqual(new Set(["Courier"]));
    expect(new Set(display.glyphs.map(g => g.baselineY)).size).toBe(expectedRows.length);
    expect(content).toContain("re W n");
    expect(content.split("re f").length - 1).toBe(mode === "multi" ? 2 : mode === "empty" || mode === "clear" || mode === "unmatched" ? 0 : 1);
    const raster = output.getPage(0).renderToBitmap({ scale: 1 });
    // Sample the blank right edge of each row, away from text and the border.
    const gray = (row: number) => raster.data[((120 - (72 - 2 - row * 12 - 6)) * 160 + 130) * 4];
    const selectedRow = mode === "top" ? 0 : 1;
    if (mode !== "empty" && mode !== "clear" && mode !== "unmatched") expect(gray(selectedRow)).toBeLessThan(230);
    expect(gray(mode === "top" ? 1 : 0)).toBe(255);
    expect(output.cos.resolveArray(dictGet(widget, "Opt"))!.items).toHaveLength(8);
  });
}
