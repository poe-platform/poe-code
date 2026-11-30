import { expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "./codecs/index.js";
import { decodeTiffToStorage } from "./codecs/tiff-input-storage.js";
import { readImageMetadataFromSource } from "./codecs/metadata-source.js";

it.each([true, false].flatMap(little => [1, 2].map(alpha => ({ little, alpha }))))("retains 16-bit Lab and alpha across storage chunks (little=$little, alpha=$alpha)", async ({ little, alpha }) => {
  const count = 513, pixels = [32768, 12345, 50000, 40000];
  const directory = 8 + count * 8;
  const tags = [[256, count], [257, 1], [258, 16], [259, 1], [262, 8], [273, 8], [277, 4], [278, 1], [279, count * 8], [338, alpha]];
  const bytes = new Uint8Array(directory + 2 + tags.length * 12 + 4), view = new DataView(bytes.buffer);
  bytes.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]);
  view.setUint32(4, directory, little);
  for (let i = 0; i < count; i++) pixels.forEach((sample, channel) => view.setUint16(8 + i * 8 + channel * 2, sample, little));
  view.setUint16(directory, tags.length, little);
  tags.forEach(([tag, value], i) => {
    const at = directory + 2 + i * 12;
    view.setUint16(at, tag!, little); view.setUint16(at + 2, 4, little);
    view.setUint32(at + 4, 1, little); view.setUint32(at + 8, value!, little);
  });
  // ImageMagick disassociates the on-disk samples before interpreting signed chroma.
  const expected = alpha === 1 ? [0.8192, 0.808625, 0.75, 40000 / 65535]
    : [32768 / 65535, 0.5 + 12345 / 65535, 0.5 - 15535 / 65535, 40000 / 65535];
  const image = decodeImage(bytes);
  expect(image).toMatchObject({ magickColorspace: "CIELab", hasAlpha: true, channels: 4, bitsPerSample: 16 });
  for (let i = 0; i < count; i++) expected.forEach((value, channel) => expect(image.hueSamples![i * 4 + channel]).toBeCloseTo(value, 12));
  expect(readImageMetadata(bytes)).toMatchObject({ magickColorspace: "CIELab" });

  const source = { size: bytes.length, async read(position: number, length: number) { return bytes.slice(position, position + length); } };
  const memory = new Uint8Array(count * 128);
  let allocated = 0;
  const storage = {
    allocate(length: number) { const position = allocated; allocated += length; return position; },
    async write(position: number, bytes: Uint8Array) { memory.set(bytes, position); },
    async read(position: number, length: number) { return memory.slice(position, position + length); },
  };
  const signal = new AbortController().signal;
  const stored = await decodeTiffToStorage(source, storage, signal);
  expect(stored).toMatchObject({ magickColorspace: "CIELab", hasAlpha: true, channels: 4 });
  expect(new Float64Array(memory.slice(stored.storedHueSamples!, stored.storedHueSamples! + count * 32).buffer)).toEqual(image.hueSamples);
  expect(memory.slice(stored.position, stored.position + count * 4)).toEqual(image.data);
  expect(new Uint16Array(memory.slice(stored.storedData16!.position, stored.storedData16!.position + count * 8).buffer)).toEqual(image.data16);
  allocated = 0;
  expect(await readImageMetadataFromSource(source, signal, undefined, storage)).toMatchObject({ magickColorspace: "CIELab" });
});
