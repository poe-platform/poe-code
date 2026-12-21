import {deflateSync} from "node:zlib";
import {expect, it} from "vitest";
import {makeChunk, PNG_SIGNATURE} from "./png-chunks.js";
import {decodePngImage} from "./png.js";
import {decodePngToStorage, type ImageByteStorage} from "./png-storage.js";

function fixture(width: number, height: number, depth: number, color: number, interlace: boolean) {
  const channels = color === 6 ? 4 : color === 4 ? 2 : color === 2 ? 3 : 1;
  const bits = channels * depth, stride = Math.max(1, bits / 8);
  const passes = interlace ? [[0,0,8,8], [4,0,8,8], [0,4,4,8], [2,0,4,4], [0,2,2,4], [1,0,2,2], [0,1,1,2]] : [[0,0,1,1]];
  const raw: number[] = [];
  let scratchBytes = 0;
  for (const [pass, [x0, y0, dx, dy]] of (passes as [number, number, number, number][]).entries()) {
    if (x0 >= width || y0 >= height) continue;
    const rowBytes = Math.ceil(Math.ceil((width - x0) / dx) * bits / 8);
    scratchBytes += rowBytes;
    let previous = new Uint8Array(rowBytes);
    for (let y = y0, rowIndex = 0; y < height; y += dy, rowIndex++) {
      const row = new Uint8Array(rowBytes);
      for (let x = x0, pixel = 0; x < width; x += dx, pixel++) for (let channel = 0; channel < channels; channel++) {
        const sample = (x * 197 + y * 311 + channel * 73) & ((1 << depth) - 1);
        const offset = (pixel * channels + channel) * depth;
        if (depth < 8) row[offset >>> 3]! |= sample << (8 - depth - offset % 8);
        else if (depth === 16) {row[offset / 8] = sample >>> 8; row[offset / 8 + 1] = sample & 255;}
        else row[offset / 8] = sample;
      }
      // Start passes with Up, Average or Paeth to exercise zeroed pass history.
      const filter = (rowIndex + 2 + pass % 3) % 5;
      raw.push(filter);
      for (let index = 0; index < rowBytes; index++) {
        const left = row[index - stride] ?? 0, up = previous[index]!, upperLeft = previous[index - stride] ?? 0;
        const p = left + up - upperLeft;
        const distances = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upperLeft)];
        const paeth = [left, up, upperLeft][distances.indexOf(Math.min(...distances))]!;
        raw.push((row[index]! - [0, left, up, Math.floor((left + up) / 2), paeth][filter]!) & 255);
      }
      previous = row;
    }
  }
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height);
  header[8] = depth; header[9] = color; header[12] = Number(interlace);
  const extras = color === 3 ? [
    makeChunk("PLTE", Uint8Array.from({length: (1 << depth) * 3}, (_, i) => i * 71 & 255)),
    makeChunk("tRNS", Uint8Array.from({length: 1 << depth}, (_, i) => i * 37 & 255))
  ] : color === 0 || color === 2 ? [makeChunk("tRNS", new Uint8Array(channels * 2))] : [];
  const bytes = Buffer.concat([PNG_SIGNATURE, makeChunk("IHDR", header), ...extras,
    makeChunk("IDAT", deflateSync(Uint8Array.from(raw))), makeChunk("IEND", new Uint8Array())]);
  return {bytes, scratchBytes};
}

for (const interlace of [false, true]) {
  it.each([
    ...[[1,0], [2,0], [4,0], [8,0], [16,0], [8,2], [16,2], [1,3], [2,3], [4,3], [8,3], [8,4], [16,4], [8,6], [16,6]]
      .map(([depth, color]) => ({width: 17, height: 19, depth: depth!, color: color!})),
    {width: 1, height: 127, depth: 16, color: 6},
    {width: 3, height: 1, depth: 2, color: 3},
    {width: 1, height: 1, depth: 1, color: 0},
    {width: 2051, height: 11, depth: 16, color: 2}
  ])(`decodes all filters within one scratch row per pass, interlace=${interlace}, %j`, async ({width, height, depth, color}) => {
    const {bytes, scratchBytes} = fixture(width, height, depth, color, interlace);
    const expected = decodePngImage(bytes);
    const retainedBytes = width * height * (4 + (depth === 16 ? 8 : 0) + (color === 3 ? 1 : 0));
    const data = new Uint8Array(retainedBytes + scratchBytes), borrowed = new Uint8Array(4096);
    let end = 0, maxWindow = 0;
    const read = (input: Uint8Array, position: number, length: number) => {
      maxWindow = Math.max(maxWindow, length);
      borrowed.fill(0xa5); borrowed.set(input.subarray(position, position + length));
      return borrowed.subarray(0, length);
    };
    const storage: ImageByteStorage = {
      allocate(length) {
        const position = end; end += length;
        if (end > data.length) throw new Error("PNG scratch quota exceeded");
        return position;
      },
      async read(position, length) {return read(data, position, length);},
      async write(position, bytes) {maxWindow = Math.max(maxWindow, bytes.length); data.set(bytes, position);}
    };
    const source = {size: bytes.length, async read(position: number, length: number) {return read(bytes, position, length);}};
    const image = await decodePngToStorage(source, storage, new AbortController().signal);
    expect(data.slice(image.position, image.position + expected.data.length)).toEqual(expected.data);
    if (expected.data16) {
      const wide = data.slice(image.storedData16!.position, image.storedData16!.position + expected.data16.byteLength);
      expect(new Uint16Array(wide.buffer)).toEqual(expected.data16);
    }
    if (color === 3) {
      const indices = Uint8Array.from({length: width * height}, (_, i) => ((i % width) * 197 + Math.floor(i / width) * 311) & ((1 << depth) - 1));
      expect(data.slice(image.storedPngIndices!.position, image.storedPngIndices!.position + indices.length)).toEqual(indices);
    }
    expect(end - retainedBytes).toBe(scratchBytes);
    expect(maxWindow).toBeLessThanOrEqual(4096);
  });
}
