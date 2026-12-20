import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "../ast.js";
import { flattenDocumentFormFields, generateDocumentFormAppearances, setDocumentFormField } from "./forms.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

const lines = ["First line", "Second line", "Third line", "Fourth line", "gypqj END"];
const value = lines.join("\r\n");

for (const retained of [false, true]) {
  // PDFtk Java 3.3.3's 12pt Helvetica baseline and leading; other cases use AFM bounds.
  it.each([
    { font: "Helvetica", size: 12, height: 70, first: 59.828, leading: 13.872, rotation: 0 },
    { font: "Helvetica", size: 10, height: 60, first: 51.69, leading: 11.56, rotation: 0 },
    { font: "Courier", size: 12, height: 70, first: 61.34, leading: 12.66, rotation: 90 },
  ] as const)(`keeps fitting multiline descenders through fill and flatten (retained=${retained}, $font $size)`, async ({ font, size, height, first, leading, rotation }) => {
    const doc = PdfDocument.create(), page = doc.addPage([400, 200]);
    doc.addPage([100, 100]).drawText("Control", { x: 10, y: 50, size: 12 });
    const fields = [false, true].map((noScroll, i) => doc.cos.allocateObject(cosDict({
      FT: cosName("Tx"), T: cosString(`field${i}`), Subtype: cosName("Widget"),
      Ff: cosNumber(4096 | (noScroll ? 1 << 23 : 0)), DA: cosString(`/${font} ${size} Tf`),
      MK: cosDict({ R: cosNumber(rotation) }),
      Rect: cosArray([20 + i * 190, 20, 20 + i * 190 + (rotation ? height : 150), 20 + (rotation ? 150 : height)].map(v => cosNumber(v))),
    })));
    dictSet(page.pageDict, "Annots", cosArray(fields));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray(fields) }));
    const input = doc.save(), control = doc.getPage(1).renderToBitmap().data;
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    async function edit(bytes: Uint8Array, fill: boolean, flatten: boolean): Promise<PdfDocument> {
      if (!retained) {
        const result = PdfDocument.load(bytes);
        if (fill) for (let i = 0; i < 2; i++) setDocumentFormField(result.cos, `field${i}`, value);
        generateDocumentFormAppearances(result.cos);
        if (flatten) flattenDocumentFormFields(result.cos);
        return PdfDocument.load(result.save());
      }
      await writeFuseFile(fs, "/input", bytes);
      const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
      const document = await PdfRetainedDocument.open(source, storage);
      try {
        const edited = await editRetainedDocument(document, storage, {
          formUpdates: fill ? [0, 1].map(i => ({ name: `field${i}`, value })) : [], flattenForms: flatten,
        });
        try {
          const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
          return PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
        } finally { await edited.close(); }
      } finally { await document.close(); await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); }
    }
    const filled = await edit(input, true, false);
    expect(filled.getFormFields().map(field => field.value)).toEqual([value, value]);
    const annotations = filled.cos.resolveArray(dictGet(filled.getPage(0).pageDict, "Annots"))!;
    for (const ref of annotations.items) {
      const field = filled.cos.resolveDict(ref)!;
      const ap = filled.cos.resolveDict(dictGet(field, "AP"))!;
      const stream = filled.cos.resolve(dictGet(ap, "N"));
      expect(stream?.kind).toBe("stream");
      if (stream?.kind !== "stream") throw new Error("Missing appearance");
      const tokens = Buffer.from(filled.cos.decodeStream(stream)).toString().split(" ");
      const offsets = tokens.flatMap((token, i) => token === "Td" ? [Number(tokens[i - 1])] : []);
      expect(offsets).toHaveLength(5);
      expect(offsets[0]).toBeCloseTo(first, 3);
      for (const offset of offsets.slice(1)) expect(offset).toBeCloseTo(-leading, 3);
    }
    const together = await edit(input, true, true), separate = await edit(filled.save(), false, true);
    const pixels = together.getPage(0).renderToBitmap({ scale: 2 }).data;
    for (const result of [together, separate]) {
      const glyphs = result.getPage(0).evaluateDisplayList().glyphs;
      expect(glyphs.map(glyph => glyph.unicode).join("")).toBe(lines.join("").repeat(2));
      let offset = 0;
      for (let field = 0; field < 2; field++) for (const [row, line] of lines.entries()) {
        const baseline = rotation ? 20 + field * 190 + height - first + row * leading : 20 + first - row * leading;
        for (const glyph of glyphs.slice(offset, offset + line.length)) expect(rotation ? glyph.matrix[4] : glyph.baselineY).toBeCloseTo(baseline, 3);
        offset += line.length;
      }
      expect(result.getPage(0).renderToBitmap({ scale: 2 }).data.every((byte, i) => byte === pixels[i])).toBe(true);
      expect(result.getPage(1).renderToBitmap().data.every((byte, i) => byte === control[i])).toBe(true);
    }
    expect(together.getFormFields()).toEqual([]); expect(separate.getFormFields()).toEqual([]);
  });
}
