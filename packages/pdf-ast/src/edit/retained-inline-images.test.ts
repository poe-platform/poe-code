import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "../ast.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

it.each([false, true])("resolves a retained inline image's named palette (indirect value: %s)", async indirect => {
  const original = PdfDocument.create(), page = original.addPage();
  const palette = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]);
  const colorSpace = cosArray([cosName("Indexed"), cosName("DeviceRGB"), cosNumber(3), cosString(palette)]);
  dictSet(page.dict, "Resources", original.cos.allocateObject(cosDict({
    ColorSpace: original.cos.allocateObject(cosDict({ Palette: indirect ? original.cos.allocateObject(colorSpace) : colorSpace })),
  })));
  page.setRawContentStream(Buffer.concat([Buffer.from("BI /W 2 /H 2 /BPC 8 /CS /Palette ID "), Uint8Array.of(0, 1, 2, 3), Buffer.from(" EI")]));
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", original.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    const edited = await editRetainedDocument(document, storage, { externalizeInlineImages: { minBytes: 0 } });
    try {
      const chunks = [];
      for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
      const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
      const images = output.cos.resolveDict(dictGet(output.getPages()[0]!.getResourcesDict(), "XObject"))!;
      expect(images.entries).toHaveLength(1);
      const image = output.cos.resolve(images.entries[0]!.value);
      expect(image?.kind).toBe("stream");
      if (image?.kind !== "stream") throw new Error("Missing image stream");
      const resolved = output.cos.resolve(dictGet(image.dict, "ColorSpace"));
      expect(resolved?.kind).toBe("array");
      if (resolved?.kind !== "array") throw new Error("Missing resolved palette");
      expect(resolved.items.map(item => item.kind)).toEqual(["name", "name", "number", "string"]);
      const lookup = resolved.items[3]!;
      expect(lookup.kind === "string" && lookup.bytes).toEqual(palette);
      expect(output.cos.decodeStream(image).slice(0, 4)).toEqual(Uint8Array.of(0, 1, 2, 3));
    } finally { await edited.close(); }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
