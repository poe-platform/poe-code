import { serializeFormAppearanceChunks } from "./form-appearance-chunks.js";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "../ast.js";
import { flattenDocumentFormFields, setDocumentFormField } from "./forms.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

for (const retained of [false, true]) {
  it.each([
    ["First\rSecond\rThird", "First\nSecond\nThird"],
    ["\rFirst\r\rSecond\r", "\nFirst\n\nSecond\n"],
    ["\nFirst\n\nSecond\n", "\nFirst\n\nSecond\n"],
    ["\r\nFirst\r\n\r\nSecond\r\n", "\nFirst\n\nSecond\n"],
    ["\rFirst\r\nSecond\n\rThird\r", "\nFirst\nSecond\n\nThird\n"],
  ])(`preserves multiline field values and visible lines (retained=${retained}): %j`, async (value, lf) => {
    const doc = PdfDocument.create(), page = doc.addPage([260, 200]);
    doc.addPage([260, 200]).drawText("Control page", { x: 30, y: 100, size: 14 });
    const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("field"), Subtype: cosName("Widget"),
      Ff: cosNumber(4096), DA: cosString("/Helvetica 14 Tf"), Rect: cosArray([30, 20, 230, 180].map(v => cosNumber(v))) }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
    const input = doc.save(), control = doc.getPage(1).renderToBitmap().data;
    const expected = PdfDocument.load(input); setDocumentFormField(expected.cos, "field", lf);
    const filledPixels = PdfDocument.load(expected.save()).getPage(0).renderToBitmap().data;
    flattenDocumentFormFields(expected.cos);
    const pixels = PdfDocument.load(expected.save()).getPage(0).renderToBitmap().data;
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    async function edit(bytes: Uint8Array, text?: string, flatten = false): Promise<PdfDocument> {
      if (!retained) {
        const result = PdfDocument.load(bytes);
        if (text !== undefined) setDocumentFormField(result.cos, "field", text);
        if (flatten) flattenDocumentFormFields(result.cos);
        return PdfDocument.load(result.save());
      }
      await writeFuseFile(fs, "/input", bytes);
      const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
      try {
        const edited = await editRetainedDocument(document, storage, { formUpdates: text === undefined ? [] : [{ name: "field", value: text }], flattenForms: flatten });
        try {
          const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
          return PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
        } finally { await edited.close(); }
      } finally { await document.close(); await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(await readFuseFile(fs, "/input")).toEqual(bytes); }
    }
    const filled = await edit(input, value);
    expect(filled.getFormFields()[0]!.value).toBe(value);
    const together = await edit(input, value, true), separate = await edit(filled.save(), undefined, true);
    for (const [result, expectedPixels] of [[filled, filledPixels], [together, pixels], [separate, pixels]] as const) {
      expect(result.getPageCount()).toBe(2);
      expect(result.getPage(0).renderToBitmap().data.every((byte, i) => byte === expectedPixels[i])).toBe(true);
      expect(result.getPage(1).renderToBitmap().data.every((byte, i) => byte === control[i])).toBe(true);
    }
    expect(together.getFormFields()).toEqual([]); expect(separate.getFormFields()).toEqual([]);
  });
}

it.each([
  ["First\rSecond\rThird", ["First", "Second", "Third"]],
  ["\rFirst\r\rSecond\r", ["", "First", "", "Second", ""]],
  ["\nFirst\n\nSecond\n", ["", "First", "", "Second", ""]],
  ["\r\nFirst\r\n\r\nSecond\r\n", ["", "First", "", "Second", ""]],
  ["\rFirst\r\nSecond\n\rThird\r", ["", "First", "Second", "", "Third", ""]],
] as const)("lays out all PDF line separators in %j without encoding them", (text, lines) => {
  const encoded: string[] = [];
  const output = Buffer.concat([...serializeFormAppearanceChunks(text, {
    width: 200, height: 100, fontSize: 14, multiline: true,
    encodeCharacter(character) { encoded.push(character); return character.charCodeAt(0); },
  })]).toString("ascii");
  expect(output).toBe(`/Tx BMC q BT /F1 14 Tf 2 85.966 Td (${lines.join(") Tj 0 -16.184 Td (")}) Tj ET Q EMC\n`);
  expect(encoded).not.toContain("\r");
  expect(encoded).not.toContain("\n");
});
