import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { rotateYuvFrame } from "./rotate.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Two 8x8 frames at 4fps. FFmpeg 7.0.2 preserves these Y/U/V/A samples at
// exact quadrants. Compute expected plane coordinates independently of rotate.
for (const [format, planes] of [["yuva444p", 4], ["yuv444p", 3]] as const) {
  const input = Buffer.from(Array.from({ length: 2 * planes * 64 }, (_, i) =>
    (7 * (i % 8) + 11 * (Math.floor(i / 8) % 8) +
      19 * Math.floor(i / (planes * 64)) + 47 * (Math.floor(i / 64) % planes)) % 256));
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
    it(`preserves every ${format} plane through ${filter}`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const expected = input.map((_, i) => {
        const x = i % 8, y = Math.floor(i / 8) % 8;
        const [sx, sy] = [[x, y], [y, 7 - x], [7 - x, 7 - y], [7 - y, x]][turns]!;
        return input[Math.floor(i / 64) * 64 + sy! * 8 + sx!]!;
      });
      assert.deepEqual(volume.readFileSync("/out"), expected);
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}

it("accounts for the alpha plane, fills expanded borders, and permits cancellation", async () => {
  const data = new Uint8Array(16);
  const pixels = Uint8Array.from([0, 7, 11, 18, 47, 54, 58, 65, 94, 101, 105, 112, 141, 148, 152, 159]);
  const frame = { data, width: 2, height: 2, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { rgba: data, pixels, width: 2, height: 2, format: 79, colorspace: 5, fullRange: 0 } };
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 32 });
  const rotated = await rotateYuvFrame(frame, 0, 2, 2, false, budget);
  assert.deepEqual(rotated!.native!.pixels, pixels);
  assert.equal(rotated!.native!.rgba, rotated!.data);
  assert.equal(rotated!.native!.format, 79);
  assert.equal(budget.getStats().currentMemoryBytes, 32);
  await assert.rejects(rotateYuvFrame(frame, 0, 2, 2, false,
    new MediaBudgetTracker({ maxMemoryBytes: 31 })), /maxMemoryBytes/);
  const expanded = await rotateYuvFrame(frame, 0, 8, 8, false, new MediaBudgetTracker());
  assert.deepEqual([0, 1, 2, 3].map(plane => expanded!.native!.pixels[plane * 64]), [16, 128, 128, 255]);
  const controller = new AbortController();
  const filtering = rotateYuvFrame(frame, 0, 8, 8, false, new MediaBudgetTracker(), controller.signal);
  controller.abort(new Error("stop alpha rotation"));
  await assert.rejects(filtering, /stop alpha rotation/);
});
