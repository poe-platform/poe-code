import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { applyFeedback } from "./feedback.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Native FFmpeg 7.0.2 preserves every plane for null and reverses only the
// rectangle's rows for hflip. Generate the expected samples without RGB conversion.
for (const [format, sub, planes] of [["yuva444p", 1, 4], ["yuva420p", 2, 4], ["yuv444p", 1, 3]] as const) {
  for (const [size, count, extent] of [[8, 2, 4], [32, 2, 4], [32, 8, 16]] as const) {
    for (const filter of ["null", "hflip"] as const) {
      it(`preserves ${format} feedback ${filter}: ${size}x${size}, ${count} frames, ${extent}x${extent} tile`, async () => {
        const input: number[] = [];
        const expected: number[] = [];
        for (let t = 0; t < count; t++) for (let plane = 0; plane < planes; plane++) {
          const scale = plane === 1 || plane === 2 ? sub : 1;
          const width = size / scale;
          const left = 2 / scale, end = (2 + extent) / scale;
          for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
            input.push((7 * x + 11 * y + 19 * t + 47 * plane) % 256);
            const flipped = filter === "hflip" && x >= left && x < end && y >= left && y < end;
            expected.push((7 * (flipped ? left + end - 1 - x : x) + 11 * y + 19 * t + 47 * plane) % 256);
          }
        }
        const volume = Volume.fromJSON({ "/in": Buffer.from(input) });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand({ limits: {
          maxCpuMs: 1000, maxMemoryBytes: 4 * 1024 * 1024, maxInputBytes: 2 * 1024 * 1024,
          maxOutputBytes: 2 * 1024 * 1024, maxFrames: 64, maxPixelsPerFrame: 16384
        } }), {
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", `${size}x${size}`,
            "-framerate", "4", "-i", "/in", "-filter_complex",
            `[0:v][loop]feedback=x=2:y=2:w=${extent}:h=${extent}[out][crop];[crop]${filter}[loop]`,
            "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(volume.readFileSync("/out"), Buffer.from(expected));
        assert.deepEqual(volume.readFileSync("/in"), Buffer.from(input));
      });
    }
  }
}

it("accounts for native alpha allocations and cancels during feedback tile processing", async () => {
  const data = new Uint8Array(8 * 8 * 4);
  const pixels = new Uint8Array(data.length);
  const frame = { width: 8, height: 8, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { width: 8, height: 8, format: 79, colorspace: 5, fullRange: 0, pixels, rgba: data } };
  const rectangle = { x: 2, y: 2, w: 4, h: 4 };
  // RGBA tile + four native planes + regenerated tile preview = 192 bytes.
  await assert.rejects(applyFeedback([frame], rectangle, async () => {
    assert.fail("the native tile allocation must exhaust the budget before filtering");
  }, new MediaBudgetTracker({ maxMemoryBytes: 191 })), /maxMemoryBytes/);
  // Reinsertion must also account for the complete native and preview buffers.
  await assert.rejects(applyFeedback([frame], rectangle, async tiles => tiles,
    new MediaBudgetTracker({ maxMemoryBytes: 192 + 2 * data.length - 1 })), /maxMemoryBytes/);
  const controller = new AbortController();
  await assert.rejects(applyFeedback([frame], rectangle, async tiles => {
    controller.abort();
    return tiles;
  }, new MediaBudgetTracker(), controller.signal), { name: "AbortError" });
  assert.deepEqual(pixels, new Uint8Array(data.length));
});
