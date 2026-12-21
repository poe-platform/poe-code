import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg n7.0.2 setpts config_output_video sets the link frame_rate to {1, 0}.
// Passthrough filters retain it and showinfo prints the rational verbatim.
for (const [filter, frameRate, firstPts] of [
  ["showinfo", "4/1", 0],
  ["setpts=PTS+2,showinfo", "1/0", 2],
  ["setpts=PTS+2,setsar=1,showinfo", "1/0", 2],
] as const) {
  it(`preserves the link frame rate in ${filter}`, async () => {
    const input = Buffer.from(Array.from({ length: 96 }, (_, i) => (17 * i) % 256));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "4x4",
        "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), input);
    const lines = stderr.trim().split("\n");
    assert.equal(lines[0], `[showinfo] config in time_base: 1/4, frame_rate: ${frameRate}`);
    assert.equal(lines[1], "[showinfo] config out time_base: 0/0, frame_rate: 0/0");
    assert.equal(lines.length, 6, stderr);
    for (let n = 0; n < 2; n++) {
      assert.ok(lines[n * 2 + 2]!.startsWith(`[showinfo] n:${n} pts:${firstPts + n} pts_time:${(firstPts + n) / 4} `), stderr);
    }
  });
}
