import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { extractPageAnnotations } from "../content/evaluator.js";
import { serializeCosDocument } from "../cos/writer.js";

const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
function fixture(width = 0.4, flags = 0, color = [0.8, 0.6, 0.6]) {
  const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
  dictSet(page.pageDict, "Annots", cosArray([doc.cos.allocateObject(cosDict({
    Subtype: cosName("Link"), Rect: numbers([20, 30, 80, 70]),
    Border: numbers([0, 0, width]), C: numbers(color), F: cosNumber(flags),
    A: cosDict({ S: cosName("URI"), URI: cosString("https://example.test") })
  }))]));
  return { doc, page };
}

it("paints Link borders at their rectangle with the specified color and width", () => {
  const thin = fixture(), thick = fixture(5);
  const bitmap = thin.page.renderToBitmap({ scale: 5 });
  const pixel = (x: number, y: number) => Array.from(bitmap.data.slice((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 3));
  expect(pixel(250, 150)).toEqual([204, 153, 153]);
  expect(pixel(250, 160)).toEqual([255, 255, 255]);
  const painted = (data: Uint8Array | Uint8ClampedArray) => data.filter((v, i) => i % 4 === 0 && v < 255).length;
  expect(painted(thick.page.renderToBitmap({ scale: 5 }).data)).toBeGreaterThan(painted(bitmap.data) * 5);
  expect(extractPageAnnotations(thin.doc.cos, thin.page.pageDict)[0]?.uri).toBe("https://example.test");
});

it.each([350, 700, 913])("preserves all Link border edges at output size %s", size => {
  for (const rotation of [0, 90, 180, 270]) {
    const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
    const reference = PdfDocument.create().addPage([612, 792]);
    for (const target of [page, reference]) dictSet(target.pageDict, "Rotate", cosNumber(rotation));
    dictSet(page.pageDict, "Annots", cosArray([doc.cos.allocateObject(cosDict({
      Subtype: cosName("Link"), Rect: numbers([72, 501.832, 374.4, 520.696]),
      Border: numbers([0, 0, 0.4]), C: numbers([0.8, 0.6, 0.6])
    }))]));
    reference.setRawContentStream("0.8 0.6 0.6 RG 0.4 w 72 501.832 302.4 18.864 re S");
    const options = { scale: size / 792 };
    expect(Buffer.from(page.renderToBitmap(options).data).equals(Buffer.from(reference.renderToBitmap(options).data)), `rotation ${rotation}`).toBe(true);
  }
});

it.each([
  { width: 0 }, { flags: 2 }, { flags: 32 }, { color: [] }, { hideAnnotations: true }
])("omits invisible Link borders: %j", ({ width, flags, color, hideAnnotations }) => {
  const { page } = fixture(width, flags, color);
  expect(page.renderToBitmap({ hideAnnotations }).data.every(v => v === 255)).toBe(true);
});

it("renders retained Link borders and preserves URI extraction", async () => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { PdfFileSource } = await import("../source.js");
  const { PdfRetainedDocument } = await import("../retained-document.js");
  const { renderRetainedPagePixels } = await import("./retained-page-pixels.js");
  const { doc, page } = fixture(5);
  const bytes = serializeCosDocument({ rootRef: doc.cos.rootRef, objects: [...doc.cos.objects.values()] });
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", bytes);
  const storage = { fs: fs, directory: "/scratch" };
  const source = await PdfFileSource.open(fs, "/input.pdf");
  const backing = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  const retained = await PdfRetainedDocument.open(source, storage, {
    valueArrays: { arrayStorage: backing, storedArrayKeys: ["Annots", "Border", "C"] }
  });
  try {
    for await (const retainedPage of retained.pages()) {
      const annotations = [];
      for await (const annotation of retainedPage.annotations()) annotations.push(annotation);
      expect(annotations[0]?.uri).toBe("https://example.test");
      for (const hideAnnotations of [false, true]) {
        const rendered = await renderRetainedPagePixels(retainedPage, storage, { scale: 1, hideAnnotations, tileSize: 64, imageStorage: backing });
        const chunks = [];
        for await (const chunk of rendered.pixels) chunks.push(chunk);
        expect(Buffer.concat(chunks)).toEqual(Buffer.from(page.renderToBitmap({ scale: 1, hideAnnotations }).data));
      }
    }
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(bytes);
  } finally {
    await retained.close();
    await source.close();
    await backing.close();
  }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
