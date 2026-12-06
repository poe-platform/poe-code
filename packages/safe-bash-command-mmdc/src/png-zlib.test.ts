import assert from "node:assert/strict";
import test from "node:test";
import {constants, crc32, deflateSync, inflateSync} from "node:zlib";
import {decodePngToRgba, encodeRgbaToPng} from "./png.js";

function chunk(type: string, data: Uint8Array): Buffer {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(type, 4);
  result.set(data, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

function png(width: number, height: number, compressed: Uint8Array): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", compressed), chunk("IEND", new Uint8Array())]);
}

for (const options of [{level: 0}, {strategy: constants.Z_FIXED}, {level: 6}]) {
  test(`PNG decoding accepts native zlib output ${JSON.stringify(options)}`, () => {
    const width = 128, height = 129, filtered = new Uint8Array((width * 4 + 1) * height);
    const expected = new Uint8Array(width * height * 4);
    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width * 4; column++) {
        const value = (row + column) % 13;
        filtered[row * (width * 4 + 1) + column + 1] = value;
        expected[row * width * 4 + column] = value;
      }
    }
    assert.deepEqual(decodePngToRgba(png(width, height, deflateSync(filtered, options))), {width, height, rgba: expected});
  });
}

test("PNG decoding rejects corrupt zlib checksums even with a valid PNG CRC", () => {
  const compressed = deflateSync(Uint8Array.of(0, 10, 20, 30, 255), {strategy: constants.Z_FIXED});
  compressed[compressed.length - 1]! ^= 1;
  assert.throws(() => decodePngToRgba(png(1, 1, compressed)), {code: "E_IO"});
});

test("PNG decoding rejects truncated zlib data even with a valid PNG CRC", () => {
  const compressed = deflateSync(Uint8Array.of(0, 10, 20, 30, 255));
  for (const length of [0, 2, compressed.length - 1]) {
    assert.throws(() => decodePngToRgba(png(1, 1, compressed.subarray(0, length))), {code: "E_IO"});
  }
});

for (const length of [4, 6]) {
  test(`PNG decoding rejects ${length} decoded bytes for a five-byte scanline`, () => {
    const compressed = deflateSync(new Uint8Array(length), {strategy: constants.Z_FIXED});
    assert.throws(() => decodePngToRgba(png(1, 1, compressed)), {code: "E_IO"});
  });
}

test("PNG encoding preserves pixels across Rust transfer boundaries and native inflation", () => {
  const width = 257, height = 129;
  const rgba = Uint8Array.from({length: width * height * 4}, (_, i) => i * 37 + 11);
  const output = encodeRgbaToPng(rgba, width, height), idat = [];
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
  for (let at = 8; at < output.length;) {
    const length = view.getUint32(at);
    const type = Buffer.from(output.subarray(at + 4, at + 8)).toString();
    assert.equal(view.getUint32(at + 8 + length), crc32(output.subarray(at + 4, at + 8 + length)));
    if (type === "IDAT") idat.push(output.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const filtered = inflateSync(Buffer.concat(idat));
  assert.equal(filtered.length, (width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    assert.equal(filtered[row], 1);
    for (let x = 0; x < width * 4; x++) {
      const at = y * width * 4 + x;
      assert.equal(filtered[row + x + 1], (rgba[at]! - (x >= 4 ? rgba[at - 4]! : 0)) & 255);
    }
  }
  assert.deepEqual(decodePngToRgba(output).rgba, rgba);
});
