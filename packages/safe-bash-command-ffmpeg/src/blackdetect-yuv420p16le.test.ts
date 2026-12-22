import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 boundaries for adjacent limited-range 16-bit Y samples.
for (const size of [8, 16]) {
  for (const [pixTh, threshold] of [[0, 4096], [0.1, 9702], [0.5, 32128], [0.9, 54553]] as const) {
    for (const picTh of [0.5, 0.98]) {
      it(`preserves yuv420p16le boundaries at ${size}x${size}, pix_th=${pixTh}, pic_th=${picTh}`, async () => {
        const pixels = size * size;
        const input = Buffer.concat([0, pixels, pixels / 2, pixels / 2 - 1, pixels - 1, 0, pixels, pixels].map(black => {
          const frame = Buffer.alloc(pixels * 3);
          for (let i = 0; i < pixels; i++) frame.writeUInt16LE(i < black ? threshold : threshold + 1, i * 2);
          for (let i = pixels * 2; i < frame.length; i += 2) frame.writeUInt16LE(32768, i);
          return frame;
        }));
        const volume = Volume.fromJSON({ "/in": input });
        const errors: Uint8Array[] = [];
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv420p16le",
            "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in", "-vf",
            `blackdetect=d=2:pic_th=${picTh}:pix_th=${pixTh},metadata=mode=print:file=/out`,
            "-fps_mode", "passthrough", "-pix_fmt", "yuv420p16le", "-bitexact", "-f", "rawvideo", "/frames"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
        } as never, volume);
        const error = Buffer.concat(errors).toString();
        assert.equal(result.exitCode, 0, error);
        assert.deepEqual(volume.readFileSync("/frames"), input);
        assert.equal(error, ""); // d=2 suppresses interval logs, not boundary metadata.
        const end = picTh === 0.5 ? 3 : 2;
        assert.equal(volume.readFileSync("/out", "utf8"), [
          "frame:1    pts:1       pts_time:0.25", "lavfi.black_start=0.25",
          `frame:${end}    pts:${end}       pts_time:${end / 4}`, `lavfi.black_end=${end / 4}`,
          "frame:4    pts:4       pts_time:1", "lavfi.black_start=1",
          "frame:5    pts:5       pts_time:1.25", "lavfi.black_end=1.25",
          "frame:6    pts:6       pts_time:1.5", "lavfi.black_start=1.5", ""
        ].join("\n"));
      });
    }
  }
}
