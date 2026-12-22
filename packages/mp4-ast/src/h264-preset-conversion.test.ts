import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { encodeH264PresetTrack } from "./h264-preset.js";
import { decodeH264Samples } from "./h264.js";
import { MediaBudgetTracker, type MediaTrack } from "./types.js";

const frames = Array.from({ length: 4 }, (_, f) => {
  const pixels = Uint8Array.from({ length: 3072 }, (_, i) =>
    32 + (i % 32 * 13 + Math.floor(i % 1024 / 32) * 7 + f * 19 + Math.floor(i / 1024) * 37) % 192);
  const data = new Uint8Array(4096);
  return { width: 32, height: 32, keyframe: true, data, ptsSeconds: f / 4, durationSeconds: 1 / 4,
    native: { pixels, rgba: data, width: 32, height: 32, format: 5, colorspace: 5, fullRange: 0 } };
});
const track: MediaTrack = { id: 1, type: "video", handlerType: "vide", language: "und", enabled: true,
  timescale: 4, duration: 4, width: 32, height: 32, codecDescriptions: [], samples: [], decodedVideoFrames: frames };

// FFmpeg 7.0.2: raw yuv444p, 32x32 at 4 fps, libx264 -preset fast
// -tune film -crf 0 -pix_fmt yuv420p -bitexact. Hash covers all decoded planes.
for (const pixelFormat of ["yuv420p", "yuv444p"]) {
  it(`preserves planar luma and matches lossless native ${pixelFormat} output`, () => {
    const encoded = encodeH264PresetTrack(track, "fast", undefined, undefined, undefined, undefined, undefined, "film", 0, pixelFormat);
    assert.equal(encoded.codecDescriptions[0]!.pixFmt, pixelFormat);
    const decoded = [...decodeH264Samples(encoded.samples, encoded.codecDescriptions, 32, 32, 4)];
    assert.equal(decoded.length, frames.length);
    const hash = createHash("sha256");
    for (const [index, frame] of decoded.entries()) {
      const pixels = frame.native!.pixels;
      assert.deepEqual(pixels.subarray(0, 1024), frames[index]!.native.pixels.subarray(0, 1024));
      if (pixelFormat === "yuv444p") assert.deepEqual(pixels, frames[index]!.native.pixels);
      hash.update(pixels);
    }
    if (pixelFormat === "yuv420p") {
      assert.equal(hash.digest("hex"), "73bd01bc5f73ae664f5ac0c6ea2bfc04bc77fed6b4b663913404025094bf2ebc");
      // The same recorded output decoded by FFmpeg to yuv444p exercises
      // the reverse chroma expansion without changing its retained luma.
      const expanded = encodeH264PresetTrack({ ...track, decodedVideoFrames: decoded }, "fast", undefined,
        undefined, undefined, 0, undefined, undefined, undefined, "yuv444p");
      const expandedHash = createHash("sha256");
      for (const frame of decodeH264Samples(expanded.samples, expanded.codecDescriptions, 32, 32, 4)) {
        expandedHash.update(frame.native!.pixels);
      }
      assert.equal(expandedHash.digest("hex"), "e0b0058bad1aff07915583854de7de79c37f79fafefde00dfbb2f47bdf7c9386");
    }
  });
}

for (const invalidation of ["rgba", "width", "height"] as const) {
  it(`ignores retained planes after changing ${invalidation}`, () => {
    const frame = frames[0]!;
    const changed = { ...frame, native: { ...frame.native,
      [invalidation]: invalidation === "rgba" ? frame.data.slice() : 16 } };
    const edited = encodeH264PresetTrack({ ...track, decodedVideoFrames: [changed] }, "fast", undefined,
      undefined, undefined, 0, undefined, undefined, undefined, "yuv420p");
    const { native: ignoredNative, ...rgbaFrame } = frame;
    const fallback = encodeH264PresetTrack({ ...track, decodedVideoFrames: [rgbaFrame] },
      "fast", undefined, undefined, undefined, 0, undefined, undefined, undefined, "yuv420p");
    assert.deepEqual(edited.samples, fallback.samples);
  });
}

it("accounts for chroma conversion scratch and releases it on memory rejection", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 150000 });
  assert.throws(() => encodeH264PresetTrack(track, "fast", budget, undefined, undefined, 0,
    undefined, undefined, undefined, "yuv420p"), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU during chroma conversion and releases scratch after interruption", t => {
  const budget = new MediaBudgetTracker();
  let checks = 0;
  t.mock.method(budget, "checkCpu", () => { if (++checks === 5) throw new Error("CPU limit"); });
  assert.throws(() => encodeH264PresetTrack(track, "fast", budget, undefined, undefined, 0,
    undefined, undefined, undefined, "yuv420p"), /CPU limit/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
