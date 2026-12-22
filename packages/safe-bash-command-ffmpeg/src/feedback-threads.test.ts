import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { parseFeedbackGraph } from "./feedback.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const graph = "[0:v][loop]feedback=x=2:y=1:w=4:h=4:threads=1[main][crop];[crop]hflip[loop]";

for (const frames of [2, 5]) {
  it(`accepts feedback threads=1 and mirrors only the rectangle in ${frames} gray frames`, async () => {
    const input = Buffer.from(Array.from({ length: frames * 256 }, (_, index) =>
      (523 * Math.floor(index / 256) + 251 * Math.floor(index % 256 / 16) + 137 * (index % 16) + 57) % 256));
    // FFmpeg 7.0.2 mirrors x=2..5 on y=1..4; all other pixels are unchanged.
    const expected = Buffer.from(input);
    for (let frame = 0; frame < frames; frame++) {
      for (let y = 1; y <= 4; y++) for (let x = 2; x <= 5; x++) {
        expected[frame * 256 + y * 16 + x] = input[frame * 256 + y * 16 + 7 - x]!;
      }
    }
    for (const filter of [graph.replace(":threads=1", ""), graph]) {
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "", reserved = 0, peak = 0;
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 4 * 1024 * 1024, maxInputBytes: 2 * 1024 * 1024,
        maxOutputBytes: 2 * 1024 * 1024, maxFrames: 64, maxPixelsPerFrame: 16384
      } }), {
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-filter_complex", filter,
          "-map", "[main]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) {
          reserved += bytes; peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(volume.readFileSync("/out"), expected);
      assert.deepEqual(volume.readFileSync("/in"), input);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    }
  });
}

it("validates feedback thread options separately from rectangle coordinates", () => {
  for (const value of ["0", "1", "2", "2147483647", "default", "1+1"]) {
    assert.deepEqual(parseFeedbackGraph(graph.replace("threads=1", `threads=${value}`), ["[main]"])!.rectangle,
      { x: 2, y: 1, w: 4, h: 4 });
  }
  for (const value of ["-1", "2147483648", "", "bogus", "-1:threads=1"]) {
    assert.throws(() => parseFeedbackGraph(graph.replace("threads=1", `threads=${value}`), ["[main]"]), /feedback:/);
  }
  assert.throws(() => parseFeedbackGraph(graph.replace("threads=1", "threads=1:4"), ["[main]"]), /feedback:/);
});
