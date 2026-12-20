import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";
import { createXfadeTransition } from "./xfade.js";

for (const format of ["rawvideo", "framecrc"]) {
  for (const transition of ["fade", "0", "fade+0", "0+0", "1-1", "0.5"]) {
    it(`xfade transition=${transition} preserves ${format} pixels and timing`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.alloc(108, 40), "/in2": Buffer.alloc(108, 200) });
      const input = ["-f", "rawvideo", "-pixel_format", "gbrp", "-video_size", "3x3", "-framerate", "2"];
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 1048576, maxFrames: 64, maxPixelsPerFrame: 2048,
        maxInputBytes: 65536, maxOutputBytes: 131072, maxDurationSeconds: 8
      } }), {
        args: ["-v", "error", ...input, "-i", "/in", ...input, "-i", "/in2",
          "-filter_complex", `[0:v][1:v]xfade=transition=${transition}:duration=1:offset=0[out]`,
          "-map", "[out]", "-frames:v", "4", "-fps_mode", "passthrough", "-pix_fmt", "gbrp", "-f", format, "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      // Recorded FFmpeg 5.1.4 outputs for four 3x3 GBRP frames at 2 fps.
      if (format === "rawvideo") {
        assert.deepEqual(output, Buffer.concat([40, 120, 200, 200].map(value => Buffer.alloc(27, value))));
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/2"));
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)), [
          [0, 0, 0, 1, 27, 990905400], [0, 1, 1, 1, 27, 2972716200],
          [0, 2, 2, 1, 27, 660542744], [0, 3, 3, 1, 27, 660542744]
        ]);
      }
    });
  }
}

it("xfade evaluates named constants and rounds integer options to nearest even", async () => {
  const frames = [40, 200].map(value => ({ width: 3, height: 3, ptsSeconds: 0, durationSeconds: 0.5,
    keyframe: true, data: new Uint8Array(36).fill(value) }));
  for (const [option, literal] of [
    ["0.499999", "fade"], ["0.5", "fade"], ["0.500001", "wipeleft"],
    ["1.5", "wiperight"], ["2.5", "wiperight"], ["-0.5", "fade"],
    ["wipeleft+1", "wiperight"], ["revealdown+0", "revealdown"],
    ["default", "fade"], ["max", "revealdown"], ["min", "custom"],
    ["-1", "custom"], ["custom+0", "custom"], ["-0.500001", "custom"]
  ]) {
    const actual = await createXfadeTransition(option!, "A")(frames[0]!, frames[1]!, 0.5, new MediaBudgetTracker());
    const expected = await createXfadeTransition(literal!, "A")(frames[0]!, frames[1]!, 0.5, new MediaBudgetTracker());
    assert.deepEqual(actual, expected, option);
  }
});

it("xfade rejects invalid and out-of-range expressions before rounding", () => {
  for (const option of ["unknown", "fade+", "1/0", "0/0", "-1.000001", "57.000001", "58", "0b1"]) {
    assert.throws(() => createXfadeTransition(option, "A"), { message: `Unsupported xfade transition: ${option}` });
  }
  assert.throws(() => createXfadeTransition("custom+0"), { message: "xfade: custom transition requires expr" });
});
