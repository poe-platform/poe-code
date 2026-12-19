import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// FFmpeg n7: inclusive floor((16 + 219 * pix_th) * 4) for limited
// YUV420P10, floor(65535 * pix_th) for full-range integer grayscale.
for (const [format, pixTh, threshold] of [
  ["yuv420p10le", 0, 64], ["yuv420p10le", 0.1, 151], ["yuv420p10le", 1, 940],
  ["gray16le", 0, 0], ["gray16le", 0.1, 6553],
  ["gray16be", 0, 0], ["gray16be", 0.1, 6553],
  ["gray16le", 1, 65535], ["gray16be", 1, 65535]
] as const) {
  for (const [picTh, duration] of [[1, 0], [0.75, 0], [1, 0.5]] as const) {
    it(`analyzes original ${format} samples at pix_th=${pixTh}, pic_th=${picTh}, d=${duration}`, async () => {
      const above = Math.min(65535, threshold + 1);
      const luma = [
        [threshold, threshold, threshold, threshold],
        [above, above, above, above],
        [threshold, threshold, threshold, above],
        [threshold, threshold, threshold, threshold]
      ];
      const samples = luma.flatMap(frame => format === "yuv420p10le" ? [...frame, 512, 512] : frame);
      const input = Buffer.alloc(samples.length * 2);
      samples.forEach((value, i) => format === "gray16be"
        ? input.writeUInt16BE(value, i * 2) : input.writeUInt16LE(value, i * 2));
      const volume = Volume.fromJSON({ "/in.raw": input });
      const output: Uint8Array[] = [];
      const errors: Uint8Array[] = [];
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "2x2", "-framerate", "4", "-i", "/in.raw", "-vf",
          `blackdetect=d=${duration}:pix_th=${pixTh}:pic_th=${picTh},metadata=print`,
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "pipe:1"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
      } as never, volume);
      const error = Buffer.concat(errors).toString();
      assert.equal(result.exitCode, 0, error);
      assert.deepEqual(Buffer.concat(output), input);
      const expected = ["frame:0    pts:0       pts_time:0", "lavfi.black_start=0"];
      if (threshold === 65535) {
        expected.push("black_start:0 black_end:0.75 black_duration:0.75");
      } else {
        if (duration === 0) expected.push("black_start:0 black_end:0.25 black_duration:0.25");
        expected.push("frame:1    pts:1       pts_time:0.25", "lavfi.black_end=0.25");
        const start = picTh === 1 ? 0.75 : 0.5;
        expected.push(picTh === 1 ? "frame:3    pts:3       pts_time:0.75" : "frame:2    pts:2       pts_time:0.5",
          `lavfi.black_start=${start}`);
        if (duration === 0) expected.push(`black_start:${start} black_end:0.75 black_duration:${0.75 - start}`);
      }
      assert.deepEqual(error.trimEnd().split("\n"), expected);
    });
  }
}
