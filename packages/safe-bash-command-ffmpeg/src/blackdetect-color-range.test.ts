import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { blackdetect } from "./blackdetect.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2: inclusive cutoffs are 25 for pc/2 and 37 for tv.
for (const [format, bytesPerPixel] of [["yuv420p", 1.5], ["yuv422p", 2], ["yuv444p", 3]] as const) {
  for (const range of ["pc", "2", "tv"]) {
    it(`preserves ${format} pixels and blackdetect boundaries with input color_range=${range}`, async () => {
      const input = Buffer.concat([25, 26, 37, 38, 25, 38].map(luma => {
        const frame = Buffer.alloc(64 * bytesPerPixel, 128);
        frame.fill(luma, 0, 64);
        return frame;
      }));
      const volume = Volume.fromJSON({ "/in": input });
      const errors: Uint8Array[] = [];
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "8x8", "-framerate", "4", "-color_range", range, "-i", "/in", "-vf",
          "blackdetect=d=2:pic_th=0.98:pix_th=0.1,metadata=mode=print:file=/out",
          "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/frames"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(volume.readFileSync("/frames"), input);
      const end = range === "tv" ? 3 : 1;
      assert.equal(volume.readFileSync("/out", "utf8"), [
        "frame:0    pts:0       pts_time:0", "lavfi.black_start=0",
        `frame:${end}    pts:${end}       pts_time:${end / 4}`, `lavfi.black_end=${end / 4}`,
        "frame:4    pts:4       pts_time:1", "lavfi.black_start=1",
        "frame:5    pts:5       pts_time:1.25", "lavfi.black_end=1.25", ""
      ].join("\n"));
    });
  }
}

it("analyzes retained full-range planes without copying pixels and enforces budgets", async () => {
  const data = new Uint8Array(128 * 128 * 4);
  const pixels = new Uint8Array(128 * 128 * 1.5).fill(25);
  const frame = { width: 128, height: 128, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { rgba: data, pixels, width: 128, height: 128, format: 0, colorspace: 5, fullRange: 1 } };
  const diagnostics = { timescale: 4, pixelFormat: "yuv420p", logLevel: 0, async write() {} };
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 128 });
  for await (const output of blackdetect([frame], "", budget, diagnostics)) {
    assert.equal(output.data, data);
    assert.equal(output.native, frame.native);
    assert.equal(output.filterMetadata?.["lavfi.black_start"], "0");
  }
  assert.equal(budget.getStats().peakMemoryBytes, 128);
  await assert.rejects(blackdetect([frame], "", new MediaBudgetTracker({ maxMemoryBytes: 127 }), diagnostics).next(),
    { limitName: "maxMemoryBytes" });
  const reason = new Error("CPU budget exhausted");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) throw reason; };
  await assert.rejects(blackdetect([frame], "", budget, diagnostics).next(), error => error === reason);
  assert.equal(checks, 2);
});
