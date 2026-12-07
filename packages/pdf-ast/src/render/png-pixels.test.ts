import {readFileSync} from "node:fs";
import {crc32, deflateSync} from "node:zlib";
import {expect, it} from "vitest";
import {decodePng} from "./raster.js";

function png(width: number, height: number, depth: number, color: number, raw: Uint8Array, palette = new Uint8Array(), transparency = new Uint8Array()) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = depth; header[9] = color;
  const chunks: Buffer[] = [Buffer.from("89504e470d0a1a0a", "hex")];
  for (const [name, bytes] of [["IHDR", header], ["PLTE", palette], ["tRNS", transparency], ["IDAT", deflateSync(raw)], ["IEND", new Uint8Array()]] as const) {
    if (!bytes.length && name !== "IEND") continue;
    const chunk = Buffer.alloc(bytes.length + 12);
    chunk.writeUInt32BE(bytes.length); chunk.write(name, 4); chunk.set(bytes, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const vectors = readFileSync(new URL("../../../safe-bash-byte-codec-engine/tests/fixtures/png-pixels.txt", import.meta.url), "utf8")
  .trim().split("\n").filter(line => !line.startsWith("#"));
for (const [index, line] of readFileSync(new URL("../fixtures/png-adam7.txt", import.meta.url), "utf8").trim().split("\n").filter(line => !line.startsWith("#")).entries()) {
  it(`decodes independent Adam7 PNG vector ${index}`, () => {
    const [width, height, depth, color, encoded, rgba] = line.split(" ");
    const bytes = Buffer.from(encoded!, "base64"), original = Buffer.from(bytes);
    expect([...bytes.subarray(24, 29)]).toEqual([Number(depth), Number(color), 0, 0, 1]);
    const decoded = decodePng(bytes);
    expect([decoded.width, decoded.height]).toEqual([Number(width), Number(height)]);
    expect(decoded.data).toEqual(Uint8Array.from(Buffer.from(rgba!, "hex")));
    expect(bytes).toEqual(original);
  });
}

for (const [index, line] of vectors.entries()) {
  it(`expands shared independent PNG sample vector ${index}`, () => {
    const [depth, color, width, row, palette, transparency, wide] = line.split(" ");
    const hex = (value: string) => Uint8Array.from(Buffer.from(value === "-" ? "" : value, "hex"));
    const input = png(Number(width), 1, Number(depth), Number(color), Uint8Array.of(0, ...hex(row!)), hex(palette!), hex(transparency!));
    expect(decodePng(input).data).toEqual(hex(wide!).filter((_, i) => i % 2 === 0));
  });
}

it("retains grayscale recovery for absent or incomplete palettes", () => {
  for (const palette of [new Uint8Array(), Uint8Array.of(1, 2, 3, 99)]) {
    const input = png(2, 1, 8, 3, Uint8Array.of(0, 1, 2), palette, Uint8Array.of(255, 63));
    expect([...decodePng(input).data]).toEqual([1, 1, 1, 63, 2, 2, 2, 255]);
  }
});

it.each([0, 2, 4, 6].flatMap(color => [8, 16].map(depth => [color, depth])))
("retains missing-row recovery for PNG color type %i at %i bits", (color, depth) => {
  const channels = color === 6 ? 4 : color === 4 ? 2 : color === 2 ? 3 : 1;
  const input = png(1, 2, depth, color, Uint8Array.of(0, ...new Uint8Array(channels * depth / 8).fill(61)));
  expect([...decodePng(input).data.subarray(4)]).toEqual([0, 0, 0, 255]);
});

it("preserves RGBA16 pixels across bounded transfers and row boundaries", () => {
  const width = 4099, rowBytes = width * 8, raw = new Uint8Array((rowBytes + 1) * 2), expected = new Uint8Array(width * 8);
  for (let y = 0; y < 2; y++) for (let i = 0; i < width * 4; i++) {
    const value = ((y * width * 4 + i) * 197 + 11) & 65535;
    raw[y * (rowBytes + 1) + 1 + i * 2] = value >> 8;
    raw[y * (rowBytes + 1) + 2 + i * 2] = value;
    expected[y * width * 4 + i] = value >> 8;
  }
  expect(crc32(decodePng(png(width, 2, 16, 6, raw)).data)).toBe(crc32(expected));
});

it.each([[1, 8], [3, 16], [2, 4], [4, 2], [6, 1]])("rejects unsupported PNG color %i at %i bits", (color, depth) => {
  expect(() => decodePng(png(1, 1, depth, color, new Uint8Array(9)))).toThrow("Unsupported PNG encoding");
});

it.each([[26, 1], [27, 1], [28, 2], [28, 255]])("rejects unsupported PNG header method at %i with value %i", (offset, value) => {
  const input = png(1, 1, 8, 6, new Uint8Array(5));
  input[offset] = value;
  expect(() => decodePng(input)).toThrow("Unsupported PNG encoding");
});

for (const depth of [1, 2, 4]) it.each([7, 8, 9])(`preserves packed ${depth}-bit row padding at width %i`, width => {
  const rowBytes = Math.ceil(width * depth / 8), raw = new Uint8Array((rowBytes + 1) * 2), expected: number[] = [];
  for (let y = 0; y < 2; y++) for (let x = 0; x < width; x++) {
    const sample = (x + y * 3) % (1 << depth), gray = sample * 255 / ((1 << depth) - 1);
    raw[y * (rowBytes + 1) + 1 + Math.floor(x * depth / 8)]! |= sample << (8 - depth - x * depth % 8);
    expected.push(gray, gray, gray, 255);
  }
  expect([...decodePng(png(width, 2, depth, 0, raw)).data]).toEqual(expected);
});
