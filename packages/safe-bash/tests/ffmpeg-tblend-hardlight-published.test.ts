import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=hardlight.
const blended = inflateSync(Buffer.from("eNqN1PFHo3EcB/DH4/GYmTySzExmMkmSTCaTJMlJTpKcnGSS5Jycc5IkySTn3C/nJMnJnJwkyTk5J2fOZJLMzExmZmZmHo/H4zHfPs/z0/N998P1B3y+38/r831/P6JvfC9Vz0gdk5/TakEKTBWbghJ597PcFFqja1cVJsweZfSaq+t1Imuo7p7YSV70jsWTdSb6X3xMNXJU+WAyJfz2skQlkfe/qHLm4F6ruEKvvmX0urt7PpETvSPbf2tM9I3v/qszyT9RMJst/SvnRVNQBlatyqn9W7Ukd84e3mtVV9fccVZoH968rjLRO7qTtCvzhuHpWzqjy1rCby6ozckvafVBDk7v32llOURtCm3R9d/UcfvI1jWVeMdyhubpjf0omKanb9mqnPh008hLgZdfb9WiHKQ2hRDyGPLOkBdEHkPeKfICyGPIO0FeB/KayEsgz4886njwwxU9SNvQxh/rsuOs3nB3L3zPG7qnd5Ha9C0jT0ZeFXmLyJOQV0FeDHkS8srIm0eehLwS8uaQJ/4/3HwK6Tw+hXQen0I6j08hncenkNLEp5DSxKeQxs2nkMbNPZM1bu6ZrHE7Hfa4nQ573M5Pao/b+UntcTs/qT1u1zDyDOSlkRdFnoa8G+QNIq+BvBTyIsirIS+JvPBTnmMHWWnidpCVpn7cITrukDjuEAV3iNaKPB15e8hTkKcjL448BXka8raR94xwPwJNIC+5", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=hardlight", -1], ["all_mode=11", -1], ["c0_mode=hardlight", 0], ["c2_mode=11", 2]] as const) {
  test(`bundled tblend applies adjacent-frame hardlight with ${mode}`, async t => {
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
