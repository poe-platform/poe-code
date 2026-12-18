import {expect, it} from "vitest";
import {PDFDocument, PDFName, PDFRawStream, decodePDFRawStream} from "pdf-lib";
import {crc32} from "safe-bash-checksum-engine/crc32";
import {renderPdf, suppliedDefaultFont} from "./index.js";

// Recorded zlib stream for one RGB scanline: filter 0, pixel [32, 128, 192].
const compressed = Uint8Array.from([120,156,99,80,104,56,0,0,2,36,1,97]);
function png(data: Uint8Array[]): Uint8Array {
  const header = Uint8Array.from([0,0,0,1,0,0,0,1,8,2,0,0,0]);
  const chunks: Array<[string, Uint8Array]> = [["IHDR", header], ...data.map(bytes => ["IDAT", bytes] as [string, Uint8Array]), ["IEND", new Uint8Array()]];
  return Uint8Array.from([137,80,78,71,13,10,26,10, ...chunks.flatMap(([name, bytes]) => {
    const chunk = new Uint8Array(bytes.length + 12);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, bytes.length);
    chunk.set(new TextEncoder().encode(name), 4);
    chunk.set(bytes, 8);
    view.setUint32(chunk.length - 4, crc32(chunk.subarray(4, chunk.length - 4)));
    return [...chunk];
  })]);
}
const render = (data: Uint8Array[]) => renderPdf({fonts: [suppliedDefaultFont()], blocks: [{kind: "image", media: "png", width: 1, height: 1, bytes: png(data)}]});

it.each([
  [Uint8Array.from([...compressed, 0])],
  [Uint8Array.from([...compressed, ...compressed])],
  [compressed.subarray(0, 5), Uint8Array.from([...compressed.subarray(5), 0])],
  [compressed, Uint8Array.of(0)]
])("rejects trailing compressed PNG bytes across IDAT boundaries %#", async (...data) => {
  expect(await render(data).then(() => "accepted", error => ({code: error.code, message: error.message}))).toEqual({code: "E_CAPABILITY", message: "Trailing PNG compressed data"});
});

it.each([[compressed], [compressed.subarray(0, 5), compressed.subarray(5)]])("preserves pixels in a complete PNG zlib stream %#", async (...data) => {
  const pdf = await PDFDocument.load(await render(data));
  const image = pdf.context.enumerateIndirectObjects().map(([, object]) => object).find((object): object is PDFRawStream => object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"))!;
  expect([...decodePDFRawStream(image).decode()]).toEqual([32,128,192]);
});
