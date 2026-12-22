import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Compact reconstruction of the three 8x8 BGRA frames recorded with FFmpeg 7.0.2.
const input = Buffer.from([[57, 32, 32], [27, 49, 39], [22, 30, 35]].flatMap((counts, frame) =>
  Array.from({ length: 64 }, (_, pixel) => [
    ...counts.map((count, channel) => (pixel + frame * 5 + channel * 3) % 64 < count ? 31 : 210),
    frame === 0 ? 69 : 255
  ]).flat()));

for (const [filter, selected, tick, checksum] of [
  // BGRA distances for frames 1 and 2 differ only in the last floating-point bit.
  ["thumbnail=n=3", 2, 4, "b6c2a06b"],
  ["format=rgba,thumbnail=n=3", 1, 3, "0eaf8cd7"],
  // A two-frame batch has exactly equal distances, despite different alpha.
  ["trim=end_frame=2,thumbnail=n=2", 0, 2, "023d5a25"]
] as const) {
  it(`ranks packed thumbnail histograms in negotiated channel order: ${filter}`, async () => {
    const fs = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "bgra", "-video_size", "8x8",
        "-framerate", "7/3", "-i", "/in", "-vf", `setpts=PTS+2,${filter}`,
        "-fps_mode", "passthrough", "-pix_fmt", "bgra", "-bitexact", "-f", "framecrc", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, fs);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(fs.readFileSync("/out", "utf8"),
      "#tb 0: 3/7\n#media_type 0: video\n#codec_id 0: rawvideo\n#dimensions 0: 8x8\n#sar 0: 0/1\n" +
      `0,          ${tick},          ${tick},        1,      256, 0x${checksum}\n`);
    assert.ok(stderr.includes(`frame id #${selected} (pts_time=${(tick * 3 / 7).toFixed(6)}) selected`), stderr);
  });
}

// The same recorded color planes in RGB24, without an alpha channel.
const rgb = Buffer.from(Array.from({ length: input.length / 4 }, (_, pixel) =>
  [input[pixel * 4 + 2]!, input[pixel * 4 + 1]!, input[pixel * 4]!]).flat());

for (const [filter, packets, selected] of [
  ["format=bgr24,setpts=PTS+2,thumbnail=n=3,format=rgb24", [[4, "276e60ab"]], 2],
  ["format=bgr24,null,format=rgb24", [[0, "e28f48e5"], [1, "af6f4d17"], [2, "276e60ab"]], undefined],
  ["format=bgr24,setpts=PTS+2,trim=end_frame=2,thumbnail=n=2,format=rgb24", [[2, "e28f48e5"]], 0],
  ["setpts=PTS+2,thumbnail=n=3", [[3, "af6f4d17"]], 1]
] as const) {
  it(`preserves RGB24 packets and negotiated thumbnail order: ${filter}`, async () => {
    const fs = Volume.fromJSON({ "/in": rgb });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "8x8",
        "-framerate", "7/3", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", "framecrc", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, fs);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(fs.readFileSync("/out", "utf8"),
      "#tb 0: 3/7\n#media_type 0: video\n#codec_id 0: rawvideo\n#dimensions 0: 8x8\n#sar 0: 0/1\n" +
      packets.map(([tick, checksum]) => `0,          ${tick},          ${tick},        1,      192, 0x${checksum}\n`).join(""));
    if (selected !== undefined) {
      assert.ok(stderr.includes(`frame id #${selected} (pts_time=${(packets[0][0] * 3 / 7).toFixed(6)}) selected`), stderr);
    }
  });
}
