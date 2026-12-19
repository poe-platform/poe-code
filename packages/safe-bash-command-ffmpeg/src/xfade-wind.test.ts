import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createXfadeTransition } from "./xfade.js";

// Recorded from the FFmpeg n7 float32 plane model at PTS 3, 4, 5.
// Horizontal winds use y=0; vertical winds use x=0, where frand is exactly zero.
// Each 32-byte axis is identical in the three GBR planes of these input ramps.
const axes: Record<string, number[][]> = {
  hlwind: [
    [11, 30, 49, 68, 87, 106, 125, 144, 163, 182, 201, 220, 239, 2, 21, 40, 59, 78, 97, 116, 135, 152, 165, 174, 181, 184, 188, 182, 203, 216, 229, 242],
    [11, 30, 49, 68, 87, 106, 125, 144, 163, 183, 204, 225, 245, 6, 21, 34, 47, 60, 73, 86, 99, 112, 125, 138, 151, 164, 177, 190, 203, 216, 229, 242],
    [53, 83, 109, 131, 147, 160, 173, 186, 199, 212, 225, 238, 251, 8, 21, 34, 47, 60, 73, 86, 99, 112, 125, 138, 151, 164, 177, 190, 203, 216, 229, 242],
  ],
  hrwind: [
    [95, 108, 121, 134, 147, 157, 165, 172, 181, 191, 204, 220, 239, 2, 21, 40, 59, 78, 97, 116, 135, 154, 173, 192, 211, 230, 249, 12, 31, 50, 69, 88],
    [95, 108, 121, 134, 147, 160, 173, 186, 199, 212, 225, 238, 251, 8, 21, 34, 47, 60, 76, 95, 117, 140, 165, 189, 211, 230, 249, 12, 31, 50, 69, 88],
    [95, 108, 121, 134, 147, 160, 173, 186, 199, 212, 225, 238, 251, 8, 21, 34, 47, 60, 73, 86, 99, 112, 125, 138, 151, 164, 177, 190, 203, 208, 204, 193],
  ],
  vuwind: [
    [11, 107, 203, 43, 139, 235, 75, 171, 11, 107, 203, 43, 139, 235, 75, 171, 11, 107, 203, 43, 139, 230, 68, 177, 53, 208, 165, 62, 223, 127, 31, 191],
    [11, 107, 203, 43, 139, 235, 75, 171, 11, 113, 196, 49, 181, 161, 37, 190, 95, 255, 159, 63, 223, 127, 31, 191, 95, 255, 159, 63, 223, 127, 31, 191],
    [53, 208, 165, 62, 223, 127, 31, 191, 95, 255, 159, 63, 223, 127, 31, 191, 95, 255, 159, 63, 223, 127, 31, 191, 95, 255, 159, 63, 223, 127, 31, 191],
  ],
  vdwind: [
    [95, 255, 159, 63, 223, 131, 37, 184, 53, 153, 196, 43, 139, 235, 75, 171, 11, 107, 203, 43, 139, 235, 75, 171, 11, 107, 203, 43, 139, 235, 75, 171],
    [95, 255, 159, 63, 223, 127, 31, 191, 95, 255, 159, 63, 223, 127, 31, 191, 95, 248, 165, 56, 181, 200, 68, 171, 11, 107, 203, 43, 139, 235, 75, 171],
    [95, 255, 159, 63, 223, 127, 31, 191, 95, 255, 159, 63, 223, 127, 31, 191, 95, 255, 159, 63, 223, 127, 31, 191, 95, 255, 159, 63, 223, 131, 37, 184],
  ],
};

for (const [transition, expected] of Object.entries(axes)) {
  it(`${transition} matches float32 wind masks and mixing on the zero-random axis`, async () => {
    const volume = Volume.fromJSON({
      "/a": Buffer.from(Array.from({ length: 32 * 32 * 3 * 8 }, (_, i) => (19 * i + 11) % 256)),
      "/b": Buffer.from(Array.from({ length: 32 * 32 * 3 * 8 }, (_, i) => (13 * i + 95) % 256))
    });
    const options = ["-f", "rawvideo", "-pixel_format", "gbrp", "-video_size", "32x32", "-framerate", "4"];
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", ...options, "-i", "/a", ...options, "-i", "/b",
        "-filter_complex", `[0:v][1:v]xfade=duration=1:offset=0.5:transition=${transition}[out]`,
        "-map", "[out]", "-vsync", "0", "-pix_fmt", "gbrp", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 10 * 32 * 32 * 3);
    for (const [frame, axis] of expected.entries()) {
      for (let plane = 0; plane < 3; plane++) {
        const actual = Array.from({ length: 32 }, (_, i) =>
          output[(frame + 3) * 3072 + plane * 1024 + (transition[0] === "h" ? i : i * 32)]);
        assert.deepEqual(actual, axis, `PTS ${frame + 3}, plane ${plane}`);
      }
    }
  });
}

it("keeps wind rendering within memory, frame, CPU and cancellation budgets", async () => {
  const frame = { width: 32, height: 32, data: new Uint8Array(4096), ptsSeconds: 0, durationSeconds: 0.25, keyframe: true };
  const render = createXfadeTransition("hlwind");
  for (const limits of [{ maxMemoryBytes: 1 }, { maxFrames: 0 }, { maxCpuMs: -1 }]) {
    await assert.rejects(render(frame, frame, 0.25, new MediaBudgetTracker(limits)));
  }
  await assert.rejects(render(frame, frame, 0.25, new MediaBudgetTracker(), AbortSignal.abort()));
});
