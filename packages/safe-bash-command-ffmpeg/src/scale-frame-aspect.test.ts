import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// FFmpeg 5.1.4 recorded rawvideo/showinfo results; n7.0.2 vf_scale.c uses
// output SAR = input SAR * input width * output height / (input height * output width).
for (const [prefix, scale, width, height, sar] of [
  ["setsar=2/1,", "10:10:force_original_aspect_ratio=decrease:force_divisible_by=2", 10, 8, "32/15"],
  ["setsar=2/1,", "10:10:force_original_aspect_ratio=increase:force_divisible_by=2", 14, 10, "40/21"],
  ["setsar=1/2,", "10:10:force_original_aspect_ratio=decrease:force_divisible_by=2", 10, 8, "8/15"],
  ["setsar=1/2,", "10:10:force_original_aspect_ratio=increase:force_divisible_by=2", 14, 10, "10/21"],
  ["setsar=2/1,crop=6:4:1:1:keep_aspect=0,", "10:10:force_original_aspect_ratio=decrease:force_divisible_by=2", 10, 6, "9/5"],
  ["setsar=2/1,crop=6:4:1:1:keep_aspect=0,", "10:10:force_original_aspect_ratio=increase:force_divisible_by=2", 16, 10, "15/8"],
  ["setsar=1/2,crop=6:4:1:1:keep_aspect=0,", "10:10:force_original_aspect_ratio=decrease:force_divisible_by=2", 10, 6, "9/20"],
  ["setsar=1/2,crop=6:4:1:1:keep_aspect=0,", "10:10:force_original_aspect_ratio=increase:force_divisible_by=2", 16, 10, "15/32"],
  ["", "10:8", 10, 8, "0/1"],
  ["setsar=2/1,", "iw:ih", 8, 6, "2/1"],
  ["setsar=2/1,scale=10:8,", "8:6", 8, 6, "2/1"],
  ...["neighbor", "bilinear", "area", "lanczos"].map(flags =>
    ["setsar=2/1,", `10:8:flags=${flags}`, 10, 8, "32/15"] as const)
] as const) {
  const filter = `${prefix}scale=${scale},showinfo=checksum=0`;
  it(`preserves display aspect and exact frames for ${filter}`, async () => {
    const input = Buffer.concat([0, 255, 0].map(value => Buffer.alloc(8 * 6, value)));
    const volume = Volume.fromJSON({ "/in.raw": input });
    const output: Uint8Array[] = [];
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "8x6",
        "-framerate", "2", "-i", "/in.raw", "-vf", filter, "-fps_mode", "passthrough",
        "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.concat(output), Buffer.concat([0, 255, 0].map(value => Buffer.alloc(width * height, value))));
    const rows = stderr.split("\n").filter(line => line.startsWith("[showinfo] n:"));
    assert.equal(rows.length, 3, stderr);
    for (const [n, row] of rows.entries()) {
      for (const field of [`n:${n}`, `pts:${n}`, `pts_time:${n / 2}`, "duration:1", "duration_time:0.5",
        `s:${width}x${height}`, `sar:${sar}`]) {
        assert.ok(row.split(" ").includes(field), `${field}: ${row}`);
      }
    }
  });
}
