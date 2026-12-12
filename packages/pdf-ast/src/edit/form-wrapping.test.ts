import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "../ast.js";
import { setDocumentFormField } from "./forms.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";
import { editRetainedDocument } from "./retained-graph.js";
import { formTextLines } from "./form-text-lines.js";

it.each([false, true])("wraps buffered and retained fields using %s custom widths", async custom => {
  const original = PdfDocument.create(); const page = original.addPage([300, 200]);
  const field = cosDict({ T: cosString("field"), FT: cosName("Tx"), Subtype: cosName("Widget"), Ff: cosNumber(4096), DA: cosString("/F 14 Tf"), Rect: cosArray([30, 80, 230, 150].map(v => cosNumber(v))) });
  const font = cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), Encoding: cosName("WinAnsiEncoding") });
  if (custom) { dictSet(font, "FirstChar", cosNumber(32)); dictSet(font, "Widths", cosArray(Array.from({ length: 95 }, () => cosNumber(1000)))); }
  const ref = original.cos.allocateObject(field);
  dictSet(page.pageDict, "Annots", cosArray([ref]));
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([ref]), DR: cosDict({ Font: cosDict({ F: font }) }) }));
  const value = "One two three four five six seven eight nine ten eleven twelve END";
  const bytes = original.save();
  setDocumentFormField(original.cos, "field", value);
  const ap = original.cos.resolve(dictGet(original.cos.resolveDict(dictGet(field, "AP"))!, "N"));
  if (ap?.kind !== "stream") throw new Error("Missing appearance");
  const paint = new TextDecoder().decode(ap.rawBytes);
  expect(paint).toContain(custom ? "(One two three) Tj" : "(One two three four five six) Tj");
  expect(paint).toContain("END) Tj");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  try {
    const edited = await editRetainedDocument(document, storage, { formUpdates: [{ name: "field", value }] });
    try { const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk); expect(new Uint8Array(Buffer.concat(chunks))).toEqual(original.save()); }
    finally { await edited.close(); }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("checks cancellation during line measurement", () => {
  const controller = new AbortController(); let calls = 0;
  const lines = formTextLines("a".repeat(100000), 100000, () => { if (++calls === 100) controller.abort(new Error("stop measuring")); return 1; }, false, controller.signal);
  expect(() => lines.next()).toThrow("stop measuring");
  expect(calls).toBe(100);
});

it.each(["a\r\n\r\nb", "a\n\nb", "a\r\rb"])("keeps explicit empty lines in %j", value => {
  expect([...formTextLines(value, 200, () => 1, false)].map(line => value.slice(line.start, line.end))).toEqual(["a", "", "b"]);
});

it("splits oversized words without dropping or duplicating characters", () => {
  const value = "Wi".repeat(1000);
  const lines = [...formTextLines(value, 20, c => c === "W" ? 9.44 : 2.22, false)];
  expect(lines.map(line => value.slice(line.start, line.end)).join("")).toBe(value);
  expect(lines.every(line => line.width <= 20)).toBe(true);
});
