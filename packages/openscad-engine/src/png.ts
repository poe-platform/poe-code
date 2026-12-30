import type { RenderedImage } from "./render.js";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** PNG with lossless RGBA and stored DEFLATE blocks; no platform codec needed. */
export function encodePng(image: RenderedImage, maxOutputBytes = 128 * 1024 * 1024): Uint8Array {
  const { width, height, pixels } = image;
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 0x7fffffff) || pixels.length !== width * height * 4) throw new TypeError("invalid RGBA image");
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0) throw new RangeError("maxOutputBytes must be a nonnegative safe integer");
  const size = height * (width * 4 + 1), compressedSize = size + Math.ceil(size / 65535) * 5 + 6;
  if (compressedSize + 57 > maxOutputBytes) throw new RangeError("output byte limit exceeded");
  const output = new Uint8Array(compressedSize + 57), view = new DataView(output.buffer);
  output.set([137, 80, 78, 71, 13, 10, 26, 10]);
  let offset = 8;
  const chunk = (name: string, data: Uint8Array): void => {
    view.setUint32(offset, data.length);
    output.set([...name].map(c => c.charCodeAt(0)), offset + 4); output.set(data, offset + 8);
    view.setUint32(offset + 8 + data.length, crc32(output.subarray(offset + 4, offset + 8 + data.length)));
    offset += data.length + 12;
  };
  const header = new Uint8Array(13), headerView = new DataView(header.buffer);
  headerView.setUint32(0, width); headerView.setUint32(4, height); header.set([8, 6, 0, 0, 0], 8); chunk("IHDR", header);
  const data = new Uint8Array(compressedSize); data.set([0x78, 0x01]);
  const dataView = new DataView(data.buffer); let position = 2, a = 1, b = 0;
  for (let start = 0; start < size; start += 65535) {
    const length = Math.min(65535, size - start);
    data[position] = start + length === size ? 1 : 0;
    dataView.setUint16(position + 1, length, true); dataView.setUint16(position + 3, length ^ 0xffff, true); position += 5;
    for (let i = 0; i < length; i++) {
      const index = start + i, row = Math.floor(index / (width * 4 + 1)), column = index % (width * 4 + 1);
      const byte = column === 0 ? 0 : pixels[row * width * 4 + column - 1]!;
      data[position++] = byte; a = (a + byte) % 65521; b = (b + a) % 65521;
    }
  }
  dataView.setUint32(position, ((b << 16) | a) >>> 0); chunk("IDAT", data); chunk("IEND", new Uint8Array());
  return output;
}
