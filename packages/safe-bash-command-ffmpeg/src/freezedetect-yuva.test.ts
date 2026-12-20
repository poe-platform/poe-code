import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { freezedetect } from "./freezedetect.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 behavior: changing saturated chroma is not frozen,
// even when the RGB preview clips to the same color on every frame.
for (const format of ["yuva444p", "yuv444p"]) {
  for (const changing of [true, false]) {
    it(`detects ${changing ? "changing" : "static"} retained ${format} without altering samples`, async () => {
      const input = Buffer.concat(Array.from({ length: 6 }, (_, frame) => Buffer.concat([
        Buffer.alloc(128, 16), Buffer.alloc(128, 16 + (changing ? 16 * (frame % 4) : 0)),
        Buffer.alloc(128, 240), ...(format === "yuva444p" ? [Buffer.alloc(128, 255)] : [])
      ])));
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "32x4", "-framerate", "4", "-i", "/in", "-vf",
          "freezedetect=n=0.001:d=1,metadata=print", "-fps_mode", "passthrough",
          "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), input);
      assert.deepEqual(volume.readFileSync("/in"), input);
      assert.equal(stderr, changing ? "" : "lavfi.freezedetect.freeze_start: 0\n" +
        "frame:4    pts:4       pts_time:1\nlavfi.freezedetect.freeze_start=0\n");
    });
  }
}

for (const plane of [1, 3]) {
  for (const noise of ["0.015624", "16/1024"]) {
    it(`normalizes retained YUVA plane ${plane} by four components and 256 at noise ${noise}`, async () => {
      const frames = Array.from({ length: 6 }, (_, index) => {
        const data = new Uint8Array(512);
        const pixels = new Uint8Array(512);
        pixels.fill(16 * (index % 2), plane * 128, (plane + 1) * 128);
        return { width: 32, height: 4, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
          native: { rgba: data, pixels, width: 32, height: 4, format: 79, colorspace: 5, fullRange: 0 } };
      });
      let report = "";
      const output = [];
      for await (const frame of freezedetect(frames, `n=${noise}:d=1`, "yuva444p", new MediaBudgetTracker(), {
        logLevel: 32, async write(text) { report += text; }
      })) output.push(frame);
      assert.equal(report, noise === "16/1024" ? "lavfi.freezedetect.freeze_start: 0\n" : "");
      for (const [index, frame] of output.entries()) {
        assert.equal(frame.data, frames[index]!.data);
        assert.equal(frame.native, frames[index]!.native);
      }
    });
  }
}

it("preserves cancellation while comparing retained YUVA samples", async () => {
  const data = new Uint8Array(8192);
  const frame = { width: 64, height: 32, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { rgba: data, pixels: data.slice(), width: 64, height: 32, format: 79, colorspace: 5, fullRange: 0 } };
  const controller = new AbortController();
  const output = freezedetect([frame, { ...frame, ptsSeconds: 0.25 }], "n=0.001:d=1", "yuva444p",
    new MediaBudgetTracker(), { logLevel: 0, async write() {} }, controller.signal);
  assert.equal((await output.next()).value, frame);
  const comparing = output.next();
  const reason = new Error("stop comparing YUVA");
  controller.abort(reason);
  await assert.rejects(comparing, error => error === reason);
});
