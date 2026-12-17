import { expect, it } from "vitest";
import { PdfDocument, cosDict, cosName, cosNumber, cosStream, dictSet, encodeFlate } from "../index.js";

const data = Uint8Array.from({ length: 50000 }, (_, i) => Math.floor(i / 3) % 251);
it("applies compression strength to Flate streams without changing decoded data", () => {
  const low = encodeFlate(data, undefined, 1), high = encodeFlate(data, undefined, 9);
  expect(high.length).toBeLessThan(low.length);
  for (const compressionLevel of [0, 1, 9]) {
    const stream = cosStream(data, { compress: true, compressionLevel });
    expect(PdfDocument.create().cos.decodeStream(stream)).toEqual(data);
    expect(stream.rawBytes).toEqual(encodeFlate(data, undefined, compressionLevel));
  }
});
it("passes compression strength to generated object and cross-reference streams", () => {
  const doc = PdfDocument.create(), page = doc.addPage();
  dictSet(page.dict, "Resources", cosDict(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`R${i}`, doc.cos.allocateObject(cosDict({ Type: cosName("Example"), Value: cosNumber(i) }))]))));
  const low = doc.save({ objectStreams: "generate", compressionLevel: 1 });
  const high = doc.save({ objectStreams: "generate", compressionLevel: 9 });
  expect(high).not.toEqual(low);
  expect(PdfDocument.load(high).getPageCount()).toBe(1);
  expect(PdfDocument.load(low).getPageCount()).toBe(1);
});
