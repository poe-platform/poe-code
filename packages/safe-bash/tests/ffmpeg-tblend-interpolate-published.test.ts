import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=interpolate.
const blended = inflateSync(Buffer.from("eJxjUw7qOviqjkMtrP/omzpOzejbP5jEHSs23PvFLOVas+XRb5bEWec+NvAZps67+LlBwDRr8VVWRf/2fS/+sqsE9xx6XcehHnHze6OoXenaOz+ZJZwqNz74xRw3/fSHeh79pNnnPzXwGacvuMQq59Oy+9kfNqWAzv0v/7Krhl7/1ihiU7Tq1g8mMYey9Xd/MkdPOfm+nls3fsaZj/W8BilzL7DIejbufPKHVd6vbe/zP2zKQVe/NgpZ5i2/8b1RxLZ4DdCZEROPva3j0oqZeup9PY8e0JnM0m5124AulvVu3vX0D9CZl740CJhlL7n2rVHYqmAl0JmhvYdf13FqRE46/q6eSxvoTGY9dO/9QffeSnTvaaN77ze695ahe08T3Xu/0b23GN176uje+4XuvQXo3lNF995PZkmX6s0Pf7HIeDRsfwx05twLnxv4TTIWXvnaIGiRC3SmcgG697jQvfcY3Xu56N7jRPfeI3TvZaF7jwPdew/QvZeO7j12dO/dRfdeCrr32AgnbtRUCDQPNRUCzUNNhUDzUFMh0DzUVAhMTaipEJiaUFMhMLhRUyEwuFGiCRTcKNEECm5kf4CDG9kf4OBGzqTg4EbOpODgRs6k4ODm8UT3XiO6946he88N3XsN6N47jO49F3TvNaB77yC69xzRvdeA7r196N6zQ/ceShkESk0oZRAoNdmglyEf0cuQdvQyRBS9DPkgie69z+je60L3nji69z6ie68d3Xui6N77gO69FnTvEZG4AZGd+sg=", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=interpolate", -1], ["all_mode=38", -1], ["c0_mode=interpolate", 0], ["c2_mode=38", 2]] as const) {
  test(`bundled tblend applies adjacent-frame interpolate with ${mode}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", `tblend=${mode}`,
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(input.subarray(768));
    for (let frame = 0; frame < 2; frame++) {
      for (let component = 0; component < 3; component++) {
        if (plane !== -1 && component !== plane) continue;
        const start = frame * 768 + component * 256;
        blended.copy(expected, start, start, start + 256);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.equal(reserved, 0);
  });
}
