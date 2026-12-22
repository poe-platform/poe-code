import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import cases from "./fixtures/blockdetect-periods.json" with { type: "json" };
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 results; hashes verify the generated inputs match the recordings.
for (const { size, options, sha256, scores, blocks, mean } of cases) {
  it(`searches only periods ${options[0]}..${options[1]}, planes=${options[2]}, at ${size}x${size}`, async () => {
    const input = Buffer.alloc(size * size * 3 * 4);
    for (let n = 0; n < 4; n++) for (let plane = 0; plane < 3; plane++) {
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        input[((n * 3 + plane) * size + y) * size + x] = (5 * x + 7 * y + 13 * n + 19 * plane +
          82 * (Math.floor(x / (4 + 2 * plane)) % 2) + 43 * (Math.floor(y / (7 + 2 * plane)) % 2)) % 240;
      }
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const [min, max, planes] = options;
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-v", "verbose", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in", "-vf",
        `blockdetect=period_min=${min}:period_max=${max}:planes=${planes},metadata=mode=print`,
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), input);
    assert.equal(stderr, scores.map((score, n) =>
      `[blockdetect] block: ${blocks[n]}\nframe:${n}    pts:${n}       pts_time:${n / 4}\nlavfi.block=${score}\n`).join("") +
      `[blockdetect] block mean: ${mean}\n`);
  });
}
