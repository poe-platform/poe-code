import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 5.1.4: score=123 matches 123.0, but not 124.
const input = Buffer.from(Array.from({ length: 320 }, (_, i) => i % 256));
const tags = "frame:0    pts:0       pts_time:0\nscore=123\n"
  + "frame:1    pts:1       pts_time:0.2\nscore=123\n"
  + "frame:2    pts:2       pts_time:0.4\nscore=123\n"
  + "frame:3    pts:3       pts_time:0.6\nscore=123\n"
  + "frame:4    pts:4       pts_time:0.8\nscore=123\n";

for (const [score, value, matches] of [
  ["123", "123.0", true], ["123", "124", false],
  // FFmpeg n7.0.2 f_metadata.c: sscanf("%f"), fabsf(f1 - f2) < FLT_EPSILON.
  ["123", "123.000001", true],
  ["0", "0.000000059604644775390625", true],
  ["0", "0.00000011920928955078125", false],
  ["0", "-0.00000011920928955078125", false],
  ["123", "1.23e2", true], ["123", "0x1.ecp6", true],
  ["123", "123suffix", true], ["invalid", "0", false],
  ["0", "invalid", false], ["NaN", "NaN", false],
  ["Infinity", "Infinity", false]
] as const) {
  it(`selects video metadata equal to ${value} from ${score}`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "8x8",
        "-framerate", "5", "-i", "/in", "-vf",
        `metadata=mode=add:key=score:value=${score},metadata=mode=select:key=score:value=${value}:function=equal,metadata=mode=print:file=/tags`,
        "-vsync", "0", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(volume.readFileSync("/out"), matches ? input : Buffer.alloc(0));
    assert.equal(volume.readFileSync("/tags", "utf8"), matches ? tags.replaceAll("score=123", `score=${score}`) : "");
  });
}
