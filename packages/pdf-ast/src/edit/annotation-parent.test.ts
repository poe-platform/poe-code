import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, createRetainedPageCopy, cosArray, cosName, cosNumber, decodePdfString, dictGet, dictSet } from "../index.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

const fixture = new Uint8Array(readFileSync(new URL("../fixtures/annotation-parent.pdf", import.meta.url)));
for (const mode of ["buffered", "retained", "buffered-batches", "retained-batches"]) it.each([
  { selection: [1, 1], count: 1, representation: "indirect" },
  { selection: [1, 1, 3], count: 4, representation: "indirect" },
  { selection: [4, 2, 3, 1], count: 4, representation: "indirect" },
  { selection: [1, 1], count: 1, representation: "direct" },
  { selection: [1, 1], count: 1, representation: "indirect-array" },
])(`keeps annotation owners with their containing page (${mode}, $selection, $representation)`, async ({ selection, count, representation }) => {
  const source = PdfDocument.load(fixture), first = source.getPage(0);
  const originals = source.cos.resolveArray(dictGet(first.dict, "Annots"))!.items.map(ref => source.cos.resolveDict(ref)!);
  for (let index = 0; index < count; index++) {
    const page = index === 0 ? first : source.addPage([300, 300]);
    const annotations = originals.map(original => {
      const annotation = { ...original, entries: original.entries.map(entry => ({ ...entry })) };
      dictSet(annotation, "P", page.ref);
      return representation === "direct" ? annotation : source.cos.allocateObject(annotation);
    });
    // Navigation keeps its first-selected-occurrence policy; absent /P stays absent.
    annotations.push(source.cos.allocateObject({ kind: "dict", entries: [
      { key: cosName("Subtype"), value: cosName("Link") },
      { key: cosName("Rect"), value: cosArray([0, 0, 0, 0].map(value => cosNumber(value))) },
      { key: cosName("Dest"), value: cosArray([first.ref, cosName("Fit")]) },
    ] }));
    const annots = cosArray(annotations);
    dictSet(page.dict, "Annots", representation === "indirect-array" ? source.cos.allocateObject(annots) : annots);
  }
  const input = source.save(), indices = selection.map(page => page - 1);
  let bytes: Uint8Array;
  if (mode.startsWith("buffered")) {
    const target = PdfDocument.create();
    const references = indices.map(() => target.cos.allocateObject({ kind: "null" }));
    for (const batch of mode.endsWith("batches") ? indices.map(index => [index]) : [indices]) {
      const offset = target.pageCount;
      for (const step of target.copyPagesFromSteps(source, batch, {
        pageReferences: references.slice(offset, offset + batch.length),
        pageDestination: index => references[indices.indexOf(index)],
      })) void step;
    }
    bytes = target.save();
  } else {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const file = await PdfFileSource.open(fs, "/in.pdf"), storage = { fs, directory: "/scratch" };
    const retained = await PdfRetainedDocument.open(file, storage);
    try {
      const copy = await createRetainedPageCopy((mode.endsWith("batches") ? indices.map(index => [index]) : [indices]).map(batch => ({
        document: retained, indices: batch, pageDestination: (index: number) => indices.includes(index) ? indices.indexOf(index) : undefined,
      })), storage);
      try {
        const chunks = []; for await (const chunk of copy.chunks()) chunks.push(chunk);
        bytes = new Uint8Array(Buffer.concat(chunks));
      } finally { await copy.close(); }
    } finally { await retained.close(); await file.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
  const output = PdfDocument.load(bytes);
  expect(output.pageCount).toBe(selection.length);
  expect(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm")).toBeUndefined();
  const identities = new Set<number>();
  for (const [index, page] of output.getPages().entries()) {
    const annots = output.cos.resolveArray(dictGet(page.dict, "Annots"))!;
    expect(annots.items).toHaveLength(3);
    for (const [offset, ref] of annots.items.slice(0, 2).entries()) {
      const annotation = output.cos.resolveDict(ref)!;
      expect(dictGet(annotation, "P")).toMatchObject({ kind: "ref", objectNumber: page.ref.objectNumber, generationNumber: 0 });
      if (ref.kind === "ref") { expect(identities.has(ref.objectNumber)).toBe(false); identities.add(ref.objectNumber); }
      expect(dictGet(annotation, "Subtype")).toMatchObject({ decoded: offset === 0 ? "Text" : "Link" });
      expect(output.cos.resolveArray(dictGet(annotation, "Rect"))!.items.map(value => value.kind === "number" && value.value)).toEqual(offset === 0 ? [20, 20, 40, 40] : [50, 50, 100, 70]);
      if (offset === 0) {
        const contents = dictGet(annotation, "Contents")!;
        expect(contents.kind === "string" && decodePdfString(contents)).toBe("annotation ownership");
        expect(dictGet(annotation, "Open")).toMatchObject({ kind: "boolean", value: false });
        expect(dictGet(annotation, "Flags")).toMatchObject({ kind: "number", value: 0 });
      } else {
        const action = output.cos.resolveDict(dictGet(annotation, "A"))!;
        expect(dictGet(action, "S")).toMatchObject({ decoded: "URI" });
        const uri = dictGet(action, "URI")!;
        expect(uri.kind === "string" && decodePdfString(uri)).toBe("https://example.com/qa-only");
        expect(output.cos.resolveArray(dictGet(annotation, "Border"))!.items.map(value => value.kind === "number" && value.value)).toEqual([0, 0, 0]);
      }
    }
    const navigation = output.cos.resolveDict(annots.items[2])!;
    expect(dictGet(navigation, "P")).toBeUndefined();
    expect(output.cos.resolveArray(dictGet(navigation, "Dest"))!.items[0]).toMatchObject({ kind: "ref", objectNumber: output.getPage(selection.indexOf(1)).ref.objectNumber, generationNumber: 0 });
    expect(page.renderToBitmap({ scale: 0.25 })).toEqual(source.getPage(selection[index]! - 1).renderToBitmap({ scale: 0.25 }));
  }
});
