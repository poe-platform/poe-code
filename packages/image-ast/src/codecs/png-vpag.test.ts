import { expect, it } from "vitest";
import { canvasChunk, makeChunk } from "./png-chunks.js";
import { encodePngImage, readPngMetadata } from "./png.js";
import { readPngMetadataFromSource } from "./png-storage.js";

it.each([[128, 96], [0, 0], [0, 96], [128, 0]])("reads pixel vpAg dimensions with raster fallback (%sx%s)", async (width, height) => {
  const png = encodePngImage({ width: 4, height: 1, data: new Uint8Array(16) });
  for (const unit of [0, 1]) {
    const payload = new Uint8Array(9), view = new DataView(payload.buffer);
    view.setUint32(0, width); view.setUint32(4, height);
    payload[8] = unit;
    const bytes = Uint8Array.from([...png.subarray(0, 33), ...makeChunk("vpAg", payload), ...png.subarray(33)]);
    const expected = unit === 0 ? { width: width || 4, height: height || 1, x: 0, y: 0 } : undefined;
    for (const metadata of [readPngMetadata(bytes), await readPngMetadataFromSource({ size: bytes.length,
      async read(position, count) { return bytes.subarray(position, position + count); } }, new AbortController().signal)]) {
      expect(metadata).toMatchObject({ width: 4, height: 1 });
      expect(metadata.virtualCanvas).toEqual(expected);
    }
  }
});

it.each([false, true])("uses the last canvas dimensions and preserves offsets (vpAg first=%s)", first => {
  const png = encodePngImage({ width: 4, height: 1, data: new Uint8Array(16) });
  const payload = new Uint8Array(9), view = new DataView(payload.buffer);
  view.setUint32(0, 128); view.setUint32(4, 96);
  const page = makeChunk("vpAg", payload), canvas = canvasChunk({ width: 200, height: 150, x: 7, y: 8 });
  for (const offset of [false, true]) {
    const offsetPayload = new Uint8Array(9), offsetView = new DataView(offsetPayload.buffer);
    offsetView.setInt32(0, -2); offsetView.setInt32(4, 3);
    const bytes = Uint8Array.from([...png.subarray(0, 33), ...(offset ? makeChunk("oFFs", offsetPayload) : []),
      ...(first ? [...page, ...canvas] : [...canvas, ...page]), ...png.subarray(33)]);
    expect(readPngMetadata(bytes).virtualCanvas).toEqual({ width: first ? 200 : 128, height: first ? 150 : 96,
      x: offset ? -2 : 7, y: offset ? 3 : 8 });
  }
});

it.each([8, 10])("rejects malformed vpAg payload length %s", async length => {
  const png = encodePngImage({ width: 4, height: 1, data: new Uint8Array(16) });
  const payload = new Uint8Array(length), view = new DataView(payload.buffer);
  view.setUint32(0, 128); view.setUint32(4, 96);
  const bytes = Uint8Array.from([...png.subarray(0, 33), ...makeChunk("vpAg", payload), ...png.subarray(33)]);
  expect(() => readPngMetadata(bytes)).toThrow("vpAg");
  await expect(readPngMetadataFromSource({ size: bytes.length,
    async read(position, count) { return bytes.subarray(position, position + count); } },
  new AbortController().signal)).rejects.toThrow("vpAg");
});
