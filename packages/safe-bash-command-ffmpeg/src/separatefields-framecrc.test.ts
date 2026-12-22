import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// FFmpeg 7.0.2 recordings: 16x16 gray, byte i in frame t = (41*t + 17*i) % 256.
const checksums = [
  "0x08303fc0", "0x04303fc0", "0xf6614040", "0xad613f40", "0x23b03fc0", "0x36b03fc0",
  "0x12f03f40", "0x4cf04040", "0x13303fc0", "0x11303fc0", "0x91704040", "0x16703f40",
  "0x9ca13fc0", "0xcda13fc0", "0xe7e13f40", "0xf3e14040", "0x16303fc0", "0x16303fc0"
];

for (const [rate, count, clock] of [["4", 6, "1/8"], ["7/3", 7, "3/14"], ["30000/1001", 9, "1001/60000"]] as const) {
  for (const [prefix, timestamps] of [
    ["", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]],
    ["setpts=2*PTS+3,", [6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40]],
    ["setpts=PTS+floor(N/3),", [0, 1, 2, 3, 4, 6, 8, 9, 10, 11, 12, 14, 16, 17, 18, 19, 20, 22]]
  ] as const) {
    it(`retains the field clock and every packet for ${prefix}separatefields at ${rate} fps`, async () => {
      const input = Buffer.from(Array.from({ length: count * 256 }, (_, i) =>
        (41 * Math.floor(i / 256) + 17 * (i % 256)) % 256));
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "16x16",
          "-framerate", rate, "-i", "/in", "-vf", `${prefix}separatefields`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "framecrc", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), [
        `#tb 0: ${clock}`, "#media_type 0: video", "#codec_id 0: rawvideo",
        "#dimensions 0: 16x8", "#sar 0: 0/1",
        ...timestamps.slice(0, count * 2).map((pts, index) =>
          `0, ${String(pts).padStart(10)}, ${String(pts).padStart(10)},        1,      128, ${checksums[index]}`),
        ""
      ].join("\n"));
    });
  }
}
