import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { rotateYuvFrame } from "./rotate.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, with identical SIMD and scalar results. Two frames
// at 4fps; hashes cover every output sample, including exposed red borders.
for (const [format, width, height, blackHash, redHash] of [
  ["yuv420p", 8, 6, "071835e34106f6816c7e34d924f089f7e874ebf40b52a70fbabf90fe1409d5d3", "66673ab27899c0959a7062b152358caeb59d5a3accb22655996de707ea7ec7ea"],
  ["yuv420p", 7, 5, "cb7632416fc637517469ac63dca26863ebb9ad4ebe99414f41fb0e6a12714dc8", "83ba07a6819ad132266152cd89f4d3047eed308412553f63339c968199581b8e"],
  ["yuv444p", 8, 6, "48b063995d915bede7455cbec796bf4920e1b17aac937887790bdc7d7ca4626b", "45f8e5c9dec926f9edcd57a8fb32603de446f9d33189db6a0c2ad4a06c086c19"],
  ["yuv444p", 7, 5, "856d99549be795787e556a6aa598a0fab8b4d529b202842a8f72f0eeff5fbf96", "4fcac6ee7d940c8e0da06ce2547f075b68be0cc578cc20f4a463a99d9410fd69"]
] as const) {
  const samples: number[] = [];
  for (let frame = 0; frame < 2; frame++) {
    for (let plane = 0; plane < 3; plane++) {
      const subsampling = plane > 0 && format === "yuv420p" ? 2 : 1;
      for (let y = 0; y < Math.ceil(height / subsampling); y++) {
        for (let x = 0; x < Math.ceil(width / subsampling); x++) {
          samples.push(plane === 0 ? 23 + (13 * x + 29 * y + 17 * frame) % 200
            : 40 + (37 * x + 19 * y + 23 * frame + 31 * plane) % 170);
        }
      }
    }
  }
  const input = Buffer.from(samples);
  for (const [filter, hash] of [
    ["null", undefined],
    ["rotate=0:bilinear=0", undefined],
    ["rotate=0:fillcolor=red:bilinear=0", undefined],
    ["rotate=0:c=blue@0.5", undefined],
    ["rotate=PI/6:bilinear=1", blackHash],
    ["rotate=PI/6:fillcolor=red:bilinear=1", redHash]
  ] as const) {
    it(`preserves ${format} ${width}x${height} samples through ${filter}`, async () => {
      const volume = Volume.fromJSON({ "/in.raw": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out.raw"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out.raw") as Buffer;
      assert.equal(output.length, input.length);
      if (hash) assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      else assert.deepEqual(output, input);
      assert.deepEqual(volume.readFileSync("/in.raw"), input);
    });
  }
}

it("keeps colored planar rotation within memory and CPU budgets and permits cancellation", async () => {
  const data = new Uint8Array(16);
  const frame = { data, width: 2, height: 2, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
    native: { rgba: data, pixels: new Uint8Array(12), width: 2, height: 2, format: 5, colorspace: 5, fullRange: 0 } };
  const color = [255, 0, 0, 127] as const;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 448 });
  const rotated = await rotateYuvFrame(frame, 0, 8, 8, false, budget, undefined, color);
  assert.deepEqual([0, 64, 128].map(i => rotated!.native!.pixels[i]), [81, 90, 240]);
  assert.equal(budget.getStats().currentMemoryBytes, 448);
  await assert.rejects(rotateYuvFrame(frame, 0, 8, 8, false,
    new MediaBudgetTracker({ maxMemoryBytes: 447 }), undefined, color), /maxMemoryBytes/);
  const reason = new Error("stop colored rotation");
  const cpuBudget = new MediaBudgetTracker();
  cpuBudget.checkCpu = () => { throw reason; };
  await assert.rejects(rotateYuvFrame(frame, 0, 2, 2, false, cpuBudget, undefined, color), error => error === reason);
  const controller = new AbortController();
  const filtering = rotateYuvFrame(frame, 0, 8, 8, false, new MediaBudgetTracker(), controller.signal, color);
  controller.abort(reason);
  await assert.rejects(filtering, error => error === reason);
});

// Border samples recorded from upstream FFmpeg 8.0.1, including 10-bit fill
// precision, alpha, BT.709 and full-range conversion.
for (const [format, colorspace, fullRange, expected] of [
  [4, 5, 0, [81, 90, 240]],
  [5, 1, 0, [63, 102, 240]],
  [5, 5, 1, [76, 84, 255]],
  [14, 5, 0, [76, 84, 255]],
  [62, 5, 0, [327, 362, 963]],
  [79, 5, 0, [81, 90, 240, 127]]
] as const) {
  it(`converts fill at native format ${format}, matrix ${colorspace}, range ${fullRange}`, async () => {
    const data = new Uint8Array(16);
    const frame = { data, width: 2, height: 2, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
      native: { rgba: data, pixels: new Uint8Array(16), width: 2, height: 2, format, colorspace, fullRange } };
    const output = await rotateYuvFrame(frame, Math.PI / 6, 8, 8, true,
      new MediaBudgetTracker(), undefined, [255, 0, 0, 127]);
    const pixels = output!.native!.pixels;
    const chromaSize = format === 62 ? 16 : format === 4 ? 32 : 64;
    assert.deepEqual(expected.map((_, plane) => {
      const offset = plane === 0 ? 0 : 64 + (plane - 1) * chromaSize;
      return format === 62 ? new DataView(pixels.buffer).getUint16(offset * 2, true) : pixels[offset];
    }), expected);
  });
}
