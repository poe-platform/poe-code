import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictDelete, dictGet, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { serializeCosDocument } from "../cos/writer.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];
// Recorded Poppler 24.02 and MuPDF bounds (exclusive right/bottom), with CropBox
// [-7, 9, 201, 151]. ISO 32000-1 12.5.3 fixes NoRotate's upper-left anchor.
const cases = [
  { rotation: 0, bounds: [[12, 61, 52, 91], [57, 61, 97, 91], [102, 61, 142, 91], [147, 61, 187, 91]] },
  { rotation: 90, bounds: [[51, 12, 81, 52], [51, 57, 81, 97], [81, 102, 121, 132], [81, 147, 121, 177]] },
  { rotation: 180, bounds: [[156, 51, 196, 81], [111, 51, 151, 81], [106, 81, 146, 111], [61, 81, 101, 111]] },
  // The upright blue stamp covers the first 25 rows of the green control.
  { rotation: 270, bounds: [[61, 156, 91, 196], [61, 136, 91, 151], [61, 106, 101, 136], [61, 61, 101, 91]] },
];

function fixture(rotation: number, inherited: boolean, transformed: boolean) {
  const doc = PdfDocument.create(), page = doc.addPage([240, 180]);
  const attributes = inherited ? doc.cos.resolveDict(dictGet(page.pageDict, "Parent"))! : page.pageDict;
  if (inherited) for (const key of ["MediaBox", "CropBox", "Rotate"]) dictDelete(page.pageDict, key);
  dictSet(attributes, "MediaBox", numbers([-20, -10, 220, 170]));
  dictSet(attributes, "CropBox", numbers([-7, 9, 201, 151]));
  dictSet(attributes, "Rotate", cosNumber(rotation));
  const annotations = [4, 12, 20, 28].map((flags, i) => {
    const x = 5 + 45 * i;
    const appearance = doc.cos.allocateObject(cosStream(cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"), BBox: numbers([0, 0, 40, 30]),
      ...(transformed ? { Matrix: numbers([0, 1, -1, 0, 30, 0]) } : {}),
    }), new TextEncoder().encode(`${colors[i]!.map(value => value / 255).join(" ")} rg 0 0 40 30 re f 0 g 0 0 4 7 re f`)));
    return cosDict({ Subtype: cosName("Stamp"), Rect: numbers([x, 60, x + 40, 90]), F: cosNumber(flags), AP: cosDict({ N: appearance }) });
  });
  dictSet(page.pageDict, "Annots", cosArray(annotations));
  return { doc, page, annotations };
}

function checkPixels(bitmap: { width: number; height: number; data: Uint8Array | Uint8ClampedArray }, bounds: number[][], scale: number, transformed: boolean) {
  const actual = colors.map(() => [Infinity, Infinity, -Infinity, -Infinity]);
  for (let y = 0; y < bitmap.height; y++) for (let x = 0; x < bitmap.width; x++) {
    const offset = (y * bitmap.width + x) * 4;
    const color = colors.findIndex(rgb => rgb.every((value, i) => bitmap.data[offset + i] === value));
    if (color < 0) continue;
    const b = actual[color]!;
    b[0] = Math.min(b[0]!, x); b[1] = Math.min(b[1]!, y);
    b[2] = Math.max(b[2]!, x + 1); b[3] = Math.max(b[3]!, y + 1);
  }
  expect(actual).toEqual(bounds.map(b => b.map(value => value * scale)));
  for (const b of bounds.slice(2)) {
    const x = (transformed ? b[2]! - 2 : b[0]! + 1) * scale, y = (b[3]! - 2) * scale;
    expect([...bitmap.data.slice((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 3)]).toEqual([0, 0, 0]);
    const oppositeX = (transformed ? b[0]! + 1 : b[2]! - 2) * scale;
    expect([...bitmap.data.slice((y * bitmap.width + oppositeX) * 4, (y * bitmap.width + oppositeX) * 4 + 3)]).not.toEqual([0, 0, 0]);
  }
}

for (const { rotation, bounds } of cases) for (const inherited of [false, true]) for (const transformed of [false, true]) {
  it(`keeps NoRotate upright at its anchor: rotation=${rotation}, inherited=${inherited}, AP matrix=${transformed}`, async () => {
    const { doc, page } = fixture(rotation, inherited, transformed);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", serializeCosDocument({ rootRef: doc.cos.rootRef, objects: [...doc.cos.objects.values()] }));
    const source = await PdfFileSource.open(fs, "/input.pdf"), storage = { fs, directory: "/scratch" };
    const retained = await PdfRetainedDocument.open(source, storage);
    const imageStorage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
    try {
      const retainedPage = (await retained.pages().next()).value!;
      for (const scale of [1, 2]) {
        const options = { scale, useCropBox: true };
        const ordinary = page.renderToBitmap(options);
        expect([ordinary.width, ordinary.height]).toEqual((rotation % 180 ? [142, 208] : [208, 142]).map(value => value * scale));
        checkPixels(ordinary, bounds, scale, transformed);
        const rendered = await renderRetainedPagePixels(retainedPage, storage, { ...options, tileSize: 64, imageStorage });
        const chunks = []; for await (const chunk of rendered.pixels) chunks.push(chunk);
        checkPixels({ ...rendered, data: Buffer.concat(chunks) }, bounds, scale, transformed);
      }
    } finally { await imageStorage.close(); await retained.close(); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}

it("preserves NoRotate visibility, resource limits, cancellation and retained cleanup", async () => {
  const { doc, page, annotations } = fixture(90, true, true);
  dictSet(annotations[0]!, "F", cosNumber(18)); // Hidden + NoRotate
  dictSet(annotations[1]!, "F", cosNumber(48)); // NoView + NoRotate
  const off = doc.cos.allocateObject(cosDict({ Type: cosName("OCG") }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "OCProperties", cosDict({ D: cosDict({ OFF: cosArray([off]) }) }));
  dictSet(annotations[2]!, "OC", off);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", serializeCosDocument({ rootRef: doc.cos.rootRef, objects: [...doc.cos.objects.values()] }));
  const source = await PdfFileSource.open(fs, "/input.pdf"), storage = { fs, directory: "/scratch" };
  const retained = await PdfRetainedDocument.open(source, storage);
  const imageStorage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  try {
    const retainedPage = (await retained.pages().next()).value!;
    for (const hideAnnotations of [false, true]) {
      const options = { scale: 1, useCropBox: true, hideAnnotations };
      const bitmap = page.renderToBitmap(options);
      const rendered = await renderRetainedPagePixels(retainedPage, storage, { ...options, imageStorage });
      const chunks = []; for await (const chunk of rendered.pixels) chunks.push(chunk);
      expect(Buffer.concat(chunks)).toEqual(Buffer.from(bitmap.data));
      if (hideAnnotations) expect(bitmap.data.every(value => value === 255)).toBe(true);
      else {
        expect(page.evaluateDisplayList().paths).toHaveLength(2); // Yellow fill + corner marker only.
        expect([...bitmap.data.slice((148 * bitmap.width + 82) * 4, (148 * bitmap.width + 82) * 4 + 3)]).toEqual([255, 255, 0]);
      }
    }
    await expect(retainedPage.evaluateSteps(storage, { maxResourceBytes: 1 }).next()).rejects.toMatchObject({ code: "E_LIMIT" });
    const controller = new AbortController(), reason = new Error("cancel NoRotate render");
    const rendered = await renderRetainedPagePixels(retainedPage, storage, { scale: 1, chunkBytes: 128, imageStorage, signal: controller.signal });
    const iterator = rendered.pixels[Symbol.asyncIterator]();
    await iterator.next(); controller.abort(reason);
    await expect(iterator.next()).rejects.toBe(reason);
  } finally { await imageStorage.close(); await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["Square", "Widget"])("keeps generated %s appearances upright", subtype => {
  const doc = PdfDocument.create(), page = doc.addPage([240, 180]);
  page.setRotation(90);
  dictSet(page.pageDict, "Annots", cosArray([cosDict({
    Subtype: cosName(subtype), Rect: numbers([120, 60, 160, 90]), F: cosNumber(20),
    BS: cosDict({ W: cosNumber(0) }), IC: numbers([0, 0, 1]), FT: subtype === "Widget" ? cosName("Tx") : undefined,
    MK: cosDict({ BG: numbers([0, 0, 1]), R: cosNumber(90) }),
  })]));
  const bitmap = page.renderToBitmap({ scale: 1 });
  const pixel = (x: number, y: number) => [...bitmap.data.slice((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 3)];
  expect(pixel(91, 121)).toEqual([0, 0, 255]);
  expect(pixel(129, 149)).toEqual([0, 0, 255]);
  expect(pixel(89, 121)).toEqual([255, 255, 255]);
  expect(pixel(91, 151)).toEqual([255, 255, 255]);
});
