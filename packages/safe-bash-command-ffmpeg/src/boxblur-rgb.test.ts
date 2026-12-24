import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { boxblur } from "./boxblur.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/boxblur-rgb.json" with { type: "json" };

// Compact recorded outputs from FFmpeg 5.1.4 (@ffmpeg/core 0.12.10).
for (const fixture of fixtures.cases) {
  it(`matches native ${fixture.format} ${fixture.filter}`, async () => {
    const input = Buffer.from(fixtures.inputs[fixture.format as keyof typeof fixtures.inputs], "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", fixture.format,
        "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", fixture.filter,
        "-vsync", "0", "-pix_fmt", fixture.format, "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), fixture.sha256);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

it("keeps color planes and timestamps intact when only alpha is blurred", async () => {
  const pixels = Buffer.from(fixtures.inputs.gbrap, "hex");
  const data = new Uint8Array(pixels.length);
  const frame = { width: 16, height: 12, data, ptsSeconds: 1.25, durationSeconds: 0.25,
    keyframe: true, native: { pixels, rgba: data, width: 16, height: 12, format: 111, colorspace: 5, fullRange: 1 } };
  const budget = new MediaBudgetTracker();
  const frames = [frame, { ...frame, ptsSeconds: 1.5 }];
  const output = await boxblur(frames, "lr=0:ar=2:ap=1", "gbrap", budget);
  assert.equal(output.length, 2);
  for (const [index, result] of output.entries()) {
    assert.equal(result.ptsSeconds, frames[index]!.ptsSeconds);
    assert.equal(result.durationSeconds, 0.25);
    assert.equal(result.native!.rgba, result.data);
    assert.equal(result.native!.format, 111);
    assert.equal(createHash("sha256").update(result.native!.pixels).digest("hex"), fixtures.alphaOnlySha256);
    assert.deepEqual(result.native!.pixels.subarray(0, 576), new Uint8Array(pixels.subarray(0, 576)));
  }
  assert.equal(budget.getStats().currentMemoryBytes, 2 * (pixels.length + data.length));
  assert.deepEqual(pixels, Buffer.from(fixtures.inputs.gbrap, "hex"));
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  for (const argument of ["0:2", "2:0", "1:1:enable=0"]) {
    const zeroBudget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
    assert.equal((await boxblur([frame], argument, "gbrap", zeroBudget))[0], frame);
    assert.equal(zeroBudget.getStats().peakMemoryBytes, 0);
  }
});
