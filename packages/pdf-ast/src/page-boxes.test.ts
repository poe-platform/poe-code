import { describe, expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosArray, cosNumber, dictDelete, dictGet, dictSet } from "./ast.js";
import { PdfDocument } from "./document.js";
import { copyRetainedPagesChunks } from "./edit/retained-page-copy.js";
import { PdfRetainedDocument } from "./retained-document.js";
import { PdfFileSource } from "./source.js";

const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));

describe("SDK page boxes", () => {
  it("preserves the same ancillary defaults through buffered and retained page copies", async () => {
    const doc = PdfDocument.create(), page = doc.addPage([80, 50]);
    const crop = [10, 7, 65, 41];
    const parent = doc.cos.resolveDict(dictGet(page.dict, "Parent"))!;
    dictSet(parent, "CropBox", numbers(crop));
    for (const key of ["BleedBox", "TrimBox", "ArtBox"]) dictSet(parent, key, numbers([1, 2, 3, 4]));
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", doc.save());
    const storage = { fs, directory: "/scratch" };
    const source = await PdfFileSource.open(fs, "/input");
    const retained = await PdfRetainedDocument.open(source, storage);
    try {
      const chunks = [];
      for await (const chunk of copyRetainedPagesChunks(retained, [0], storage, { metadata: {} })) chunks.push(chunk);
      const copied = PdfDocument.load(new Uint8Array(Buffer.concat(chunks))).getPage(0);
      const buffered = PdfDocument.create().copyPagesFrom(doc, [0])[0]!;
      for (const candidate of [copied, buffered]) {
        expect(candidate.getCropBox()).toEqual(crop);
        expect(candidate.getBleedBox()).toEqual(crop);
        expect(candidate.getTrimBox()).toEqual(crop);
        expect(candidate.getArtBox()).toEqual(crop);
      }
    } finally {
      await retained.close();
      await source.close();
    }
  });

  it.each([
    { media: [13, 21, 93, 71], crop: [23, 28, 78, 62] },
    { media: [-93, -71, -13, -21], crop: [-78, -62, -23, -28] },
  ])("defaults ancillary boxes to CropBox at $media", ({ media, crop }) => {
    const doc = PdfDocument.create(), page = doc.addPage();
    dictSet(page.dict, "MediaBox", numbers(media));
    dictSet(page.dict, "CropBox", numbers(crop));
    for (const candidate of [page, PdfDocument.load(doc.save()).getPage(0)]) {
      expect(candidate.getMediaBox()).toEqual(media);
      expect(candidate.getCropBox()).toEqual(crop);
      expect(candidate.getBleedBox()).toEqual(crop);
      expect(candidate.getTrimBox()).toEqual(crop);
      expect(candidate.getArtBox()).toEqual(crop);
    }
    page.setCropBox(...page.getArtBox());
    const saved = PdfDocument.load(doc.save()).getPage(0);
    expect(saved.getCropBox()).toEqual(crop);
    const bitmap = saved.renderToBitmap({ scale: 1, useCropBox: true });
    expect([bitmap.width, bitmap.height]).toEqual([55, 34]);
  });

  it.each([false, true])("ignores ancestor ancillary boxes, explicit child: %s", explicit => {
    const doc = PdfDocument.create(), page = doc.addPage();
    const parent = doc.cos.resolveDict(dictGet(page.dict, "Parent"))!;
    const media = [13, 21, 93, 71], crop = [23, 28, 78, 62];
    dictDelete(page.dict, "MediaBox");
    dictSet(parent, "MediaBox", numbers(media));
    dictSet(parent, "CropBox", numbers(crop));
    const boxes = { BleedBox: [24, 29, 77, 61], TrimBox: [25, 30, 76, 60], ArtBox: [26, 31, 75, 59] };
    for (const [key, box] of Object.entries(boxes)) {
      dictSet(parent, key, numbers([1, 2, 3, 4]));
      if (explicit) dictSet(page.dict, key, doc.cos.allocateObject(numbers(box)));
    }
    for (const candidate of [page, PdfDocument.load(doc.save()).getPage(0)]) {
      expect(candidate.getMediaBox()).toEqual(media);
      expect(candidate.getCropBox()).toEqual(crop);
      expect(candidate.getBleedBox()).toEqual(explicit ? boxes.BleedBox : crop);
      expect(candidate.getTrimBox()).toEqual(explicit ? boxes.TrimBox : crop);
      expect(candidate.getArtBox()).toEqual(explicit ? boxes.ArtBox : crop);
    }
  });

  it("defaults all optional boxes to MediaBox when CropBox is absent", () => {
    const doc = PdfDocument.create(), page = doc.addPage([80, 50]);
    for (const candidate of [page, PdfDocument.load(doc.save()).getPage(0)]) {
      expect(candidate.getCropBox()).toEqual([0, 0, 80, 50]);
      expect(candidate.getBleedBox()).toEqual([0, 0, 80, 50]);
      expect(candidate.getTrimBox()).toEqual([0, 0, 80, 50]);
      expect(candidate.getArtBox()).toEqual([0, 0, 80, 50]);
    }
  });
});
