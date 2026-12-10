import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";

const names = ["Note", "Key", "Comment", "Help", "NewParagraph", "Paragraph", "Insert"];
const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
function fixture(name?: string, indirect = false) {
  const doc = PdfDocument.create(), page = doc.addPage([50, 50]);
  const annot = cosDict({ Subtype: cosName("Text"), Rect: numbers([10, 10, 34, 34]) });
  if (name) dictSet(annot, "Name", indirect ? doc.cos.allocateObject(cosName(name)) : cosName(name));
  dictSet(page.pageDict, "Annots", cosArray([doc.cos.allocateObject(annot)]));
  return { doc, page, annot };
}

it("renders distinct standard Text annotation icons, including indirect names", () => {
  const images = names.map(name => {
    const pixels = Buffer.from(fixture(name).page.renderToBitmap().data);
    expect(pixels.some(v => v !== 255), name).toBe(true);
    expect(Buffer.from(fixture(name, true).page.renderToBitmap().data)).toEqual(pixels);
    return pixels.toString("base64");
  });
  expect(new Set(images).size).toBe(names.length);
});

it.each([undefined, "Note", "Unknown"])("retains Note fallback for %s", name => {
  expect(fixture(name).page.renderToBitmap().data).toEqual(fixture().page.renderToBitmap().data);
});

it.each(names)("preserves %s color, visibility and explicit appearance", name => {
  const { doc, page, annot } = fixture(name);
  dictSet(annot, "C", numbers([1, 0, 0]));
  const pixels = page.renderToBitmap().data;
  expect(pixels.some((v, i) => i % 4 === 0 && v === 255 && pixels[i + 1] === 0 && pixels[i + 2] === 0)).toBe(true);
  expect(page.renderToBitmap({ hideAnnotations: true }).data.every(v => v === 255)).toBe(true);
  for (const flags of [2, 32]) {
    dictSet(annot, "F", cosNumber(flags));
    expect(page.renderToBitmap().data.every(v => v === 255)).toBe(true);
  }
  dictSet(annot, "F", cosNumber(0));
  dictSet(annot, "AP", cosDict({ N: doc.cos.allocateObject(cosStream(
    new TextEncoder().encode("0 1 0 rg 0 0 24 24 re f"),
    { dict: cosDict({ BBox: numbers([0, 0, 24, 24]) }) }
  )) }));
  const reference = PdfDocument.create().addPage([50, 50]);
  reference.setRawContentStream("0 1 0 rg 10 10 24 24 re f");
  expect(page.renderToBitmap().data).toEqual(reference.renderToBitmap().data);
});

it("renders all named icons through retained storage without changing the source", async () => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { PdfFileSource } = await import("../source.js");
  const { PdfRetainedDocument } = await import("../retained-document.js");
  const { renderRetainedPagePixels } = await import("./retained-page-pixels.js");
  const { serializeCosDocument } = await import("../cos/writer.js");
  for (const name of names) {
    const { doc, page } = fixture(name, true);
    const bytes = serializeCosDocument({ rootRef: doc.cos.rootRef, objects: [...doc.cos.objects.values()] });
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", bytes);
    const storage = { fs: fs, directory: "/scratch" };
    const source = await PdfFileSource.open(fs, "/input.pdf");
    const backing = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
    const retained = await PdfRetainedDocument.open(source, storage, {
      valueArrays: { arrayStorage: backing, storedArrayKeys: ["Annots", "Rect"] }
    });
    try {
      for await (const retainedPage of retained.pages()) {
        const rendered = await renderRetainedPagePixels(retainedPage, storage, { scale: 1, tileSize: 32, imageStorage: backing });
        const chunks = [];
        for await (const chunk of rendered.pixels) chunks.push(chunk);
        expect(Buffer.concat(chunks), name).toEqual(Buffer.from(page.renderToBitmap({ scale: 1 }).data));
      }
      expect(await readFuseFile(fs, "/input.pdf")).toEqual(bytes);
    } finally {
      await retained.close();
      await source.close();
      await backing.close();
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
});
