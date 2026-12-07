import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {writePngPixels} from "./png.js";

test("PNG pixel expansion matches full-precision vectors with strided output views", () => {
  const vectors = readFileSync(new URL("../tests/fixtures/png-pixels.txt", import.meta.url), "utf8");
  for (const line of vectors.trim().split("\n").filter(line => !line.startsWith("#"))) {
    const [depthText, colorText, widthText, rowText, paletteText, transparencyText, expectedText] = line.split(" ") as string[];
    const [depth, color, width] = [depthText, colorText, widthText].map(Number) as [number, number, number];
    const hex = (text: string) => Uint8Array.from(Buffer.from(text === "-" ? "" : text, "hex"));
    const expected = Buffer.from(expectedText!, "hex");
    for (const stride of [1, 2, 8]) {
      const length = ((width - 1) * stride + 1) * 4;
      const backing = new Uint8Array(length + 2).fill(61), rgba = backing.subarray(1, -1);
      const wideBacking = new Uint16Array(length + 2).fill(1234), wide = wideBacking.subarray(1, -1);
      writePngPixels(hex(rowText!), rgba, depth, color, hex(paletteText!), hex(transparencyText!), depth === 16 ? wide : undefined, stride);
      for (let i = 0; i < width * 4; i++) {
        const target = Math.floor(i / 4) * stride * 4 + i % 4;
        assert.equal(rgba[target], expected[i * 2], line);
        if (depth === 16) assert.equal(wide[target], expected.readUInt16BE(i * 2), line);
      }
      for (let i = 0; i < length; i++) if (Math.floor(i / 4) % stride !== 0) {
        assert.equal(rgba[i], 61); assert.equal(wide[i], 1234);
      }
      assert.equal(backing[0], 61); assert.equal(backing[length + 1], 61);
      assert.equal(wideBacking[0], 1234); assert.equal(wideBacking[length + 1], 1234);
    }
  }
});

test("PNG pixel expansion crosses bounded Wasm transfers without losing packed samples", () => {
  for (const depth of [1, 2, 4, 8, 16]) {
    const count = 8195, mask = (1 << depth) - 1;
    const row = new Uint8Array(Math.ceil(count * depth / 8));
    for (let i = 0; i < count; i++) {
      const value = (i * 197 + 11) & mask;
      if (depth === 16) { row[i * 2] = value >>> 8; row[i * 2 + 1] = value & 255; }
      else row[Math.floor(i * depth / 8)]! |= value << (8 - depth - i * depth % 8);
    }
    const rgba = new Uint8Array(count * 4), wide = new Uint16Array(count * 4);
    writePngPixels(row, rgba, depth, 0, undefined, undefined, depth === 16 ? wide : undefined);
    for (let i = 0; i < count; i++) {
      const value = ((i * 197 + 11) & mask) * 65535 / mask;
      assert.deepEqual([...rgba.subarray(i * 4, i * 4 + 4)], [value >>> 8, value >>> 8, value >>> 8, 255]);
      if (depth === 16) assert.deepEqual([...wide.subarray(i * 4, i * 4 + 4)], [value, value, value, 65535]);
    }
  }
});

test("PNG pixel expansion rejects invalid palette indexes and undersized buffers", () => {
  const rgba = new Uint8Array(4);
  assert.throws(() => writePngPixels(Uint8Array.of(1), rgba, 8, 3, Uint8Array.of(1, 2, 3)), /invalid colormap index/);
  assert.throws(() => writePngPixels(new Uint8Array(7), rgba, 16, 6), /Truncated PNG image data/);
  assert.throws(() => writePngPixels(new Uint8Array(8), rgba, 16, 6, undefined, undefined, new Uint16Array(3)), RangeError);
  for (const stride of [0, -1, 1.5, NaN]) assert.throws(() => writePngPixels(Uint8Array.of(0), rgba, 8, 0, undefined, undefined, undefined, stride), RangeError);
  for (const [depth, color] of [[0, 0], [3, 0], [16, 3], [4, 2], [8, 1], [8, 7]] as const) {
    assert.throws(() => writePngPixels(Uint8Array.of(0), rgba, depth, color), /Unsupported PNG encoding/);
  }
});

test("PNG RGBA16 transfers fill the input window and preserve low sample bytes", () => {
  const row = Uint8Array.from({length: 4097 * 8}, (_, i) => i * 197 + 11);
  const rgba = new Uint8Array(4097 * 4), wide = new Uint16Array(rgba.length);
  writePngPixels(row, rgba, 16, 6, undefined, undefined, wide);
  for (let i = 0; i < rgba.length; i++) {
    assert.equal(rgba[i], row[i * 2]);
    assert.equal(wide[i], row[i * 2]! * 256 + row[i * 2 + 1]!);
  }
});
