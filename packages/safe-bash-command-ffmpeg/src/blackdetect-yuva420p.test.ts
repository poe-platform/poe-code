import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 boundaries: limited-range Y <= floor(16 + 219 * 0.1).
for (const size of [8, 16]) {
  for (const pictureThreshold of [0.5, 0.98]) {
    it(`uses original yuva420p luma at ${size}x${size}, pic_th=${pictureThreshold}`, async () => {
      const pixels = size * size;
      const input = Buffer.concat([0, pixels, pixels / 2, pixels / 2 - 1, pixels - 1, 0, pixels, pixels].map(black => {
        const frame = Buffer.alloc(pixels * 5 / 2, 255);
        frame.fill(37, 0, black);
        frame.fill(38, black, pixels);
        frame.fill(128, pixels, pixels * 3 / 2);
        return frame;
      }));
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuva420p",
          "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in", "-vf",
          `blackdetect=d=2:pic_th=${pictureThreshold}:pix_th=0.1,metadata=mode=print:file=/out`,
          "-fps_mode", "passthrough", "-pix_fmt", "yuva420p", "-bitexact", "-f", "rawvideo", "/frames"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      // d=2 suppresses interval logs, but must not suppress start/end metadata.
      assert.equal(stderr, "");
      assert.deepEqual(volume.readFileSync("/frames"), input);
      const end = pictureThreshold === 0.5 ? 3 : 2;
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
