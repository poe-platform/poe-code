import { serializeFormAppearanceChunks } from "./form-appearance-chunks.js";
import { formAppearanceFontSteps } from "./form-appearance-font.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet, setDocumentFormField } from "../index.js";

it.each([0, 1, 2])("fits automatic single-line text with alignment %i", alignment => {
  const doc = PdfDocument.create(); const page = doc.addPage([300, 200]);
  const field = cosDict({ FT: cosName("Tx"), Subtype: cosName("Widget"), T: cosString("field"), Rect: cosArray([30, 80, 230, 150].map(n => cosNumber(n))), DA: cosString("/Helv 0 Tf"), Q: cosNumber(alignment) });
  const ref = doc.cos.allocateObject(field);
  dictSet(page.pageDict, "Annots", cosArray([ref]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([ref]) }));
  setDocumentFormField(doc.cos, "field", "ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 END");
  const ap = doc.cos.resolve(dictGet(doc.cos.resolveDict(dictGet(field, "AP"))!, "N"));
  if (ap?.kind !== "stream") throw new Error("Missing appearance");
  const tokens = new TextDecoder().decode(ap.rawBytes).split(" ");
  const size = Number(tokens[tokens.indexOf("Tf") - 1]);
  expect(size).toBeGreaterThan(7);
  expect(size).toBeLessThan(8);
});


it("fits narrow and wide glyphs, short and empty values, and preserves explicit sizes", () => {
  const size = (text: string, width = 40, fontSize = 0) => {
    const tokens = Buffer.concat([...serializeFormAppearanceChunks(text, { width, height: 70, fontSize })]).toString().split(" ");
    return Number(tokens[tokens.indexOf("Tf") - 1]);
  };
  expect(size("iiii")).toBe(18);
  expect(size("WWWW")).toBeCloseTo(36 / (4 * 0.944));
  expect(size("")).toBe(18);
  expect(size("Hi", 200)).toBe(18);
  expect(size("W".repeat(100))).toBeLessThan(1);
  expect(size("W".repeat(100), 40, 12)).toBe(12);
});

it("measures the selected font's encoding differences and explicit widths", () => {
  const font = cosDict({ Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), Encoding: cosDict({ BaseEncoding: cosName("WinAnsiEncoding"), Differences: cosArray([cosNumber(65), cosName("W"), cosNumber(87), cosName(".notdef")]) }), FirstChar: cosNumber(65), Widths: cosArray([cosNumber(1500)]) });
  const steps = formAppearanceFontSteps(font);
  let next = steps.next(); while (!next.done) next = steps.next(next.value);
  expect(next.value!.encodeCharacter("W")).toBe(65);
  expect(next.value!.characterWidth("W")).toBe(1.5);
  const output = Buffer.concat([...serializeFormAppearanceChunks("WWWW", { width: 40, height: 70, fontSize: 0, ...next.value })]).toString();
  expect(output).toContain("/F1 6 Tf");
  expect(output).toContain("(AAAA) Tj");
});

it("uses identical automatic appearances in retained and buffered writers", async () => {
  const original = PdfDocument.create(); original.addPage();
  const field = cosDict({ T: cosString("field"), FT: cosName("Tx"), Rect: cosArray([0, 0, 200, 70].map(n => cosNumber(n))), DA: cosString("/Cour 0 Tf"), Q: cosNumber(2) });
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([original.cos.allocateObject(field)]) }));
  const bytes = original.save(), expected = PdfDocument.load(bytes), value = "ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 END";
  setDocumentFormField(expected.cos, "field", value);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  try {
    const edited = await editRetainedDocument(document, storage, { formUpdates: [{ name: "field", value }] });
    try {
      const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
      expect(new Uint8Array(Buffer.concat(chunks))).toEqual(expected.save());
    } finally { await edited.close(); }
  } finally { await document.close(); await source.close(); }
});

it("checks cancellation while measuring automatic text", () => {
  const controller = new AbortController(); let measured = 0;
  const chunks = serializeFormAppearanceChunks("a".repeat(10000), { width: 200, height: 70, fontSize: 0, signal: controller.signal, characterWidth: () => { if (++measured === 100) controller.abort(new Error("cancel measurement")); return 0.5; } });
  expect(() => chunks.next()).toThrow("cancel measurement");
  expect(measured).toBe(100);
});

it.each([1, 2])("aligns short automatic values using their fitted width (Q=%i)", alignment => {
  const tokens = Buffer.concat([...serializeFormAppearanceChunks("iiii", { width: 200, height: 70, fontSize: 0, alignment })]).toString().split(" ");
  const x = Number(tokens[tokens.indexOf("Td") - 2]);
  expect(x).toBeCloseTo(alignment === 1 ? (200 - 4 * 0.222 * 18) / 2 : 198 - 4 * 0.222 * 18);
});
