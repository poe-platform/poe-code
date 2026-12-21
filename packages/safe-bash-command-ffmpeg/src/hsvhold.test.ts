import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./hsvhold-cases.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 outputs, independently checked against rational value distances.
for (const row of cases) {
  const [width, height, count, filter, hash] = row as [number, number, number, string, string];
  it(`matches native ${width}x${height}/${count} frames for ${filter}`, async () => {
    const size = width * height;
    const input = Buffer.from(Array.from({ length: size * 4 * count }, (_, offset) => {
      const pixel = offset % size;
      return (13 * (pixel % width) + 29 * Math.floor(pixel / width) +
        37 * Math.floor(offset / (size * 4)) + 53 * (Math.floor(offset / size) % 4)) % 256;
    }));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", `${width}x${height}`,
        "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
        "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    for (let frame = 0; frame < count; frame++) {
      const start = frame * 4 * size;
      assert.deepEqual(output.subarray(start, start + size), input.subarray(start, start + size));
      assert.deepEqual(output.subarray(start + 3 * size, start + 4 * size), input.subarray(start + 3 * size, start + 4 * size));
    }
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

it("preserves retained planes and timing across repeated holds", async () => {
  const data = new Uint8Array(16);
  const pixels = Uint8Array.from([0, 64, 128, 255, 10, 20, 30, 40, 50, 60, 70, 80, 0, 85, 170, 255]);
  const frame = { data, width: 4, height: 1, ptsSeconds: 0.75, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width: 4, height: 1, format: 79, colorspace: 5, fullRange: 0 } };
  const { hsvhold } = await import("./hsvhold.js");
  const { MediaBudgetTracker } = await import("@poe-code/mp4-ast");
  const filtered = await hsvhold([frame], "-180:-0.5:0.25:0.25:0", new MediaBudgetTracker());
  assert.deepEqual(filtered[0]!.native!.pixels, Uint8Array.from([
    0, 64, 128, 255, 128, 20, 128, 128, 128, 60, 128, 128, 0, 85, 170, 255
  ]));
  assert.equal(filtered[0]!.ptsSeconds, frame.ptsSeconds);
  assert.equal(filtered[0]!.durationSeconds, frame.durationSeconds);
  const repeated = await hsvhold(filtered, "-180:-0.5:0.25:0.25:0", new MediaBudgetTracker());
  assert.deepEqual(repeated[0]!.native!.pixels, filtered[0]!.native!.pixels);
  await assert.rejects(hsvhold([frame], "-180:-0.5:0.25:0.25:0", new MediaBudgetTracker({ maxMemoryBytes: 31 })), /maxMemoryBytes/);
  const controller = new AbortController();
  controller.abort(new Error("cancel hsvhold"));
  await assert.rejects(hsvhold([frame], "-180:-0.5:0.25:0.25:0", new MediaBudgetTracker(), controller.signal), /cancel hsvhold/);
  await assert.rejects(hsvhold([{ ...frame, data: new Uint8Array(16) }], "-180:-0.5:0.25:0.25:0", new MediaBudgetTracker()), /retained 8-bit YUVA444P/);
});

it("rejects unsupported HSV modes and invalid options explicitly", async () => {
  const { hsvhold } = await import("./hsvhold.js");
  const { MediaBudgetTracker } = await import("@poe-code/mp4-ast");
  for (const argument of ["", "0:-0.5:0.25", "-180:0:0.25", "-180:-0.5:-0.25", "-180:-0.5:0.25:0.25:0.5"]) {
    await assert.rejects(hsvhold([], argument, new MediaBudgetTracker()), /requires negative hue/);
  }
  for (const argument of ["hue=-361", "sat=-2", "val=2", "similarity=0", "blend=-1", "val=NaN", "val=", "unknown=1"]) {
    await assert.rejects(hsvhold([], argument, new MediaBudgetTracker()), /hsvhold:/);
  }
});
