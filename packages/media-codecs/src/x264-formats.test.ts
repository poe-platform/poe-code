import assert from "node:assert/strict";
import { it } from "node:test";
import { decodeH264 } from "./index.js";
import { encodeH264Preset } from "./x264-encoder.js";

// FFmpeg 7.0.2 libx264: -qp 0 retains planar samples and their chroma/bit depth.
for (const [format, chroma, depth, nativeFormat] of [
  ["yuv420p", 64, 8, 0], ["yuv422p", 128, 8, 4], ["yuv444p", 256, 8, 5],
  ["yuv420p10le", 64, 10, 62], ["yuv422p10le", 128, 10, 64], ["yuv444p10le", 256, 10, 68]
] as const) {
  it(`preserves lossless ${format} samples with a preset`, () => {
    const plane = (length: number, offset: number) => {
      const bytes = new Uint8Array(length * (depth === 8 ? 1 : 2));
      const view = new DataView(bytes.buffer);
      for (let i = 0; i < length; i++) {
        const value = offset + i % 31;
        if (depth === 8) bytes[i] = value;
        else view.setUint16(i * 2, value * 4 + i % 4, true);
      }
      return bytes;
    };
    const frame = { y: plane(256, 40), u: plane(chroma, 100), v: plane(chroma, 140), pts: 0, keyframe: false };
    const packets = [...encodeH264Preset([frame], 16, 16, 24, 1, "medium", -1, 0, 0, false, 23, format)];
    const decoded = [...decodeH264(packets.map(packet => ({ ...packet, duration: 1 })), new Uint8Array(), 256)];
    assert.equal(decoded.length, 1);
    assert.equal(decoded[0]!.native!.format, nativeFormat);
    assert.deepEqual(decoded[0]!.native!.pixels, new Uint8Array([...frame.y, ...frame.u, ...frame.v]));
  });
}

for (const tune of ["film", "animation", "grain", "stillimage", "psnr", "ssim", "fastdecode", "zerolatency", "film,zerolatency"]) {
  it(`encodes with the x264 ${tune} tune`, () => {
    const frame = { y: new Uint8Array(256).fill(80), u: new Uint8Array(64).fill(120), v: new Uint8Array(64).fill(140), pts: 0, keyframe: false };
    const packets = [...encodeH264Preset([frame], 16, 16, 24, 1, "medium", -1, -1, 0, tune)];
    assert.equal(packets.length, 1);
    if (tune.includes("zerolatency")) assert.equal(packets[0]!.pts, packets[0]!.dts);
  });
}

it("rejects invalid tunes and pixel formats before allocation", () => {
  assert.throws(() => [...encodeH264Preset([], 16, 16, 24, 1, "medium", -1, -1, 0, "bogus")], /tune/);
  assert.throws(() => [...encodeH264Preset([], 16, 16, 24, 1, "medium", -1, -1, 0, false, 23, "bogus")], /pixel format/);
});

it("applies film tuning rather than treating every tune as zerolatency", () => {
  const frames = Array.from({ length: 6 }, (_, pts) => ({ y: new Uint8Array(256).fill(80 + pts),
    u: new Uint8Array(64).fill(120), v: new Uint8Array(64).fill(140), pts, keyframe: false }));
  const film = [...encodeH264Preset(frames, 16, 16, 24, 1, "medium", -1, -1, 0, "film")];
  const zero = [...encodeH264Preset(frames, 16, 16, 24, 1, "medium", -1, -1, 0, "zerolatency")];
  assert.ok(film.some(packet => packet.pts !== packet.dts));
  assert.ok(zero.every(packet => packet.pts === packet.dts));
  assert.equal(film.length, frames.length);
});

it("allows lossless 4:4:4 packets larger than their uncompressed planes", () => {
  let state = 12345;
  const plane = () => Uint8Array.from({ length: 512 * 512 }, () => {
    state = Math.imul(state, 1664525) + 1013904223 | 0;
    return state >>> 24;
  });
  const frame = { y: plane(), u: plane(), v: plane(), pts: 0, keyframe: false };
  const packets = [...encodeH264Preset([frame], 512, 512, 24, 1, "ultrafast", 0, 0, 0, false, 23, "yuv444p")];
  const decoded = [...decodeH264(packets.map(packet => ({ ...packet, duration: 1 })), new Uint8Array(), 512 * 512)];
  assert.deepEqual(decoded[0]!.native!.pixels, new Uint8Array([...frame.y, ...frame.u, ...frame.v]));
});
