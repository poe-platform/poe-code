import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { renderPdfPageToBitmap } from "../index.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { flattenDocumentFormFields } from "./forms.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

it.each(["memory", "retained"])("does not expose invisible or hidden widgets when flattening %s forms", async mode => {
  const doc = PdfDocument.create(), page = doc.addPage([240, 100]);
  const flags = [0, 1, 2, 3, 4, 6, 7];
  const appearance = doc.cos.allocateObject(cosStream(new TextEncoder().encode("1 0 0 rg 0 0 20 20 re f"), {
    compress: false, dict: cosDict({ BBox: cosArray([0, 0, 20, 20].map(value => cosNumber(value))) })
  }));
  const fields = flags.map((flag, index) => doc.cos.allocateObject(cosDict({
    Subtype: cosName("Widget"), FT: cosName("Tx"), T: cosString(`field${index}`),
    V: cosString("hidden value"), F: doc.cos.allocateObject(cosNumber(flag)),
    Rect: cosArray([index * 30, 40, index * 30 + 20, 60].map(value => cosNumber(value))),
    AP: cosDict({ N: appearance })
  })));
  // A hidden widget without an appearance must not use the fallback text path.
  const fallback = cosDict({
    Subtype: cosName("Widget"), F: cosNumber(2),
    Rect: cosArray([0, 10, 100, 30].map(value => cosNumber(value)))
  });
  const fallbackRef = doc.cos.allocateObject(fallback);
  const parent = doc.cos.allocateObject(cosDict({
    FT: cosName("Tx"), T: cosString("fallback"), V: cosString("hidden fallback"), Kids: cosArray([fallbackRef])
  }));
  dictSet(fallback, "Parent", parent);
  dictSet(page.pageDict, "Annots", cosArray([...fields, fallbackRef]));
  // Detached merged field/widgets must not be painted on the first page either.
  const detached = doc.cos.allocateObject(cosDict({
    Subtype: cosName("Widget"), FT: cosName("Tx"), T: cosString("detached"),
    V: cosString("hidden detached"), F: cosNumber(2),
    Rect: cosArray([0, 70, 100, 90].map(value => cosNumber(value)))
  }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([...fields, parent, detached]) }));
  let output = doc;
  if (mode === "memory") flattenDocumentFormFields(doc.cos);
  else {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", doc.save());
    const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
    const input = await PdfRetainedDocument.open(source, storage);
    try {
      const edited = await editRetainedDocument(input, storage, { flattenForms: true });
      try {
        const chunks = [];
        for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
        output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
      } finally { await edited.close(); }
    } finally { await input.close(); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
  expect(output.getFormFields()).toEqual([]);
  const bitmap = renderPdfPageToBitmap(output.cos, 0, { dpi: 72, hideAnnotations: true });
  let unexpectedPixels = 0;
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < bitmap.width; x++) {
      const visible = y >= 40 && y < 60 && (x < 20 || (x >= 120 && x < 140));
      const offset = (y * bitmap.width + x) * 4;
      if (!visible && (bitmap.data[offset] !== 255 || bitmap.data[offset + 1] !== 255 || bitmap.data[offset + 2] !== 255)) unexpectedPixels++;
    }
  }
  expect(unexpectedPixels).toBe(0);
  for (const x of [10, 130]) {
    const offset = (50 * bitmap.width + x) * 4;
    expect(Array.from(bitmap.data.slice(offset, offset + 3))).toEqual([255, 0, 0]);
  }
});
