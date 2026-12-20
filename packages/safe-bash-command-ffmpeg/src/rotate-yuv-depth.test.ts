import { createHash } from "node:crypto";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { rotateYuvFrame } from "./rotate.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(input: Buffer, format: string, filter: string) {
  const volume = Volume.fromJSON({ "/in": input });
  const output: Uint8Array[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "pipe:1"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return Buffer.concat(output);
}

// FFmpeg 7.0.2 preserves complete sample words at exact quadrants, including
// the subsampled U/V planes. Model each plane independently of the renderer.
for (const [format, bytes, subsampling] of [["yuv420p10le", 2, 2], ["yuv444p", 1, 1]] as const) {
  const planes = [8, 8 / subsampling, 8 / subsampling];
  const input = Buffer.alloc(2 * planes.reduce((sum, size) => sum + size * size, 0) * bytes);
  let offset = 0;
  for (let frame = 0; frame < 2; frame++) {
    for (const [plane, size] of planes.entries()) {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          input.writeUIntLE(64 + (13 * x + 23 * y + 31 * frame + 97 * plane) % (bytes === 2 ? 800 : 160), offset, bytes);
          offset += bytes;
        }
      }
    }
  }
  // Recorded upstream FFmpeg 8.0.1 WASM output, including black fill,
  // fractional interpolation, and odd output chroma dimensions.
  if (format === "yuv420p10le") {
    for (const [filter, length, hash] of [
      ["rotate=PI/6:ow=12:oh=10:bilinear=0", 720, "bd48f550b95e9caab69ce58ef656ea7a530644f497b7dfe1a4870a8e677f4272"],
      ["rotate=PI/6:ow=12:oh=10", 720, "1f62bedb811f9e2050ee81b5d0c4ada820c63290875b3430a4117873a322af55"],
      ["rotate=0.4:ow=9:oh=7", 412, "eac1a46a1a8a3576d37e0024aedadf7e173b8f7893ef4ee6b27b36cdb56a8b3b"]
    ] as const) {
      it(`preserves 10-bit geometry and interpolation through ${filter}`, async () => {
        const output = await run(input, format, filter);
        assert.equal(output.length, length);
        assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      });
    }
  }
  for (const [filter, turns] of [
    ["null", 0],
    ["rotate=0:bilinear=0", 0],
    ["rotate=PI/2:bilinear=0", 1],
    ["rotate=PI:bilinear=0", 2],
    ["rotate=-PI/2:bilinear=0", 3],
    ["rotate=PI/2:bilinear=0,rotate=-PI/2:bilinear=0", 0],
    ["rotate=0", 0],
    ["rotate=PI/2", 1]
  ] as const) {
    it(`retains ${format} samples through ${filter}`, async () => {
      const expected = Buffer.alloc(input.length);
      let base = 0;
      for (let frame = 0; frame < 2; frame++) {
        for (const size of planes) {
          for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
              let sx = x, sy = y;
              for (let turn = 0; turn < turns; turn++) [sx, sy] = [sy, size - 1 - sx];
              input.copy(expected, base + (y * size + x) * bytes,
                base + (sy * size + sx) * bytes, base + (sy * size + sx + 1) * bytes);
            }
          }
          base += size * size * bytes;
        }
      }
      assert.deepEqual(await run(input, format, filter), expected);
    });
  }
}

it("rotates unaligned 10-bit planes within memory and cancellation limits", async () => {
  const data = new Uint8Array(16);
  const pixels = Buffer.from("ff0000ff0340018102ff010102ff", "hex").subarray(1, 13);
  const frame: MediaVideoFrame = {
    width: 2, height: 2, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width: 2, height: 2, rgba: data, pixels, format: 62, colorspace: 5, fullRange: 0 }
  };
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 28 });
  const result = await rotateYuvFrame(frame, 0, 2, 2, false, budget);
  assert.deepEqual(result?.native?.pixels, new Uint8Array(pixels));
  assert.equal(result?.native?.rgba, result?.data);
  assert.equal(result?.ptsSeconds, frame.ptsSeconds);
  assert.equal(budget.getStats().peakMemoryBytes, 28);
  await assert.rejects(rotateYuvFrame(frame, 0, 2, 2, false,
    new MediaBudgetTracker({ maxMemoryBytes: 27 })), { limitName: "maxMemoryBytes" });
  const reason = new Error("cancel rotation");
  await assert.rejects(rotateYuvFrame(frame, 0, 2, 2, false,
    new MediaBudgetTracker(), AbortSignal.abort(reason)), error => error === reason);
  assert.equal(await rotateYuvFrame({ ...frame, data: data.slice() }, 0, 2, 2, false,
    new MediaBudgetTracker()), undefined);
});
