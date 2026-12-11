import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "../render/retained-page-pixels.js";
import { decodeXObjectImageToRgba, extractDocumentImages } from "./images.js";
import { PdfRetainedDecodedImage } from "./retained-decoded-image.js";

const jpeg = new Uint8Array(readFileSync(new URL("../fixtures/jpeg-gray-swatches.jpg", import.meta.url)));
const samples = [0, 64, 128, 192, 255];
const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
// PDF.js process-black conversion, independent of the image decoder under test.
const black = [[255, 255, 255], [206, 207, 208], [154, 156, 159], [100, 102, 107], [44, 46, 53]];

function fixture(family: string, inverted: boolean, filter: string) {
  const doc = PdfDocument.create(), page = doc.addPage([320, 64]);
  const color = family === "DeviceGray" ? cosName(family) : cosArray([
    cosName(family), family === "DeviceN" ? cosArray([cosName("Black")]) : cosName("Black"), cosName("DeviceCMYK"),
    cosDict({ FunctionType: cosNumber(2), Domain: numbers([0, 1]), C0: numbers([0, 0, 0, 0]), C1: numbers([0, 0, 0, 1]), N: cosNumber(1) }),
  ]);
  const bytes = filter === "DCTDecode" ? jpeg : new Uint8Array(deflateSync(Uint8Array.from({ length: 320 * 64 }, (_, i) => samples[Math.floor(i % 320 / 64)]!)));
  const stream = cosStream(cosDict({ Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(320), Height: cosNumber(64),
    BitsPerComponent: cosNumber(8), ColorSpace: color, Filter: cosName(filter), ...(inverted ? { Decode: numbers([1, 0]) } : {}),
  }), bytes);
  dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ Im: doc.cos.allocateObject(stream) }) }));
  page.setRawContentStream("q 320 0 0 64 0 0 cm /Im Do Q");
  return { doc, page, stream };
}

function centers(data: Uint8Array) {
  return samples.map((_, i) => Array.from(data.slice((32 * 320 + i * 64 + 32) * 4, (32 * 320 + i * 64 + 32) * 4 + 3)));
}

for (const family of ["DeviceGray", "Separation", "DeviceN"]) {
  for (const inverted of [false, true]) {
    for (const filter of ["DCTDecode", "FlateDecode"]) {
      it.each(["buffered", "retained"])(`maps ${family} ${filter}, inverted=${inverted}, through %s decoding`, async route => {
        const { doc, stream } = fixture(family, inverted, filter);
        const expected = family === "DeviceGray" ? samples.map(value => Array(3).fill(inverted ? 255 - value : value)) : inverted
          ? [[44, 46, 53], [101, 103, 108], [155, 156, 160], [207, 207, 209], [255, 255, 255]] : black;
        if (route === "buffered") {
          expect(centers(decodeXObjectImageToRgba(doc.cos, stream, undefined).rgba)).toEqual(expected);
          if (filter === "DCTDecode") {
            const extracted = extractDocumentImages(doc.cos)[0]!;
            expect(centers(extracted.bitmap.data)).toEqual(expected);
            expect(extracted.rawJpegBytes).toEqual(jpeg);
          }
          return;
        }
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
        const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
        const retained = await PdfRetainedDocument.open(source, storage), images = retained.images();
        try {
          const image = await PdfRetainedDecodedImage.open(retained, (await images.next()).value!, storage);
          try {
            if (filter === "DCTDecode") {
              const chunks = []; for await (const chunk of image.nativeContents()) chunks.push(chunk);
              expect(new Uint8Array(Buffer.concat(chunks))).toEqual(jpeg);
            }
            const rows = []; for await (const row of image.rows()) rows.push(row);
            expect(centers(new Uint8Array(Buffer.concat(rows)))).toEqual(expected);
          } finally { await image.close(); }
        } finally { await images.return(); await retained.close(); await source.close(); }
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      });
    }
  }
}

it("renders inverted JPEG Separation colors through retained and buffered pages", async () => {
  const { doc, page } = fixture("Separation", true, "DCTDecode");
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal });
  const retained = await PdfRetainedDocument.open(source, storage), pages = retained.pages();
  try {
    const image = await renderRetainedPagePixels((await pages.next()).value!, storage, { scale: 1, imageStorage: backing });
    const chunks = []; for await (const chunk of image.pixels) chunks.push(chunk);
    const pixels = new Uint8Array(Buffer.concat(chunks));
    expect(centers(pixels)[0]).toEqual([44, 46, 53]);
    expect(centers(pixels)[4]).toEqual([255, 255, 255]);
    expect(pixels).toEqual(page.renderToBitmap({ scale: 1 }).data);
  } finally { await pages.return(); await retained.close(); await backing.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
