import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=lighten.
const blended = inflateSync(Buffer.from("eJyN1GlfjFEYBvBPgZGQkSRlK8tI1jIqlaQiqVSyJW1qWiRZQ0akVSq0kbWkhSLJXqmkaMEYoWmdZmtanHlePed6wxe4f/f/Ote5uXzf+OIv3bOsDiaUdvTq2wS+G5ho6nHiZt3Q5JVep283KLRD0p6KZfO3hF19/ku5yDkyq0bHYp+wqHVs5oYDFx+1SfSs/d/0jfPcjuW9H5y0YufJW/UyreCUCpHUaHPolWc/5QscwzOqp63bE/fg08iM9fsvPPw8rmvp96pndKnr0Zy3/ROWux/Pr5VyApMefxuYu+lQauWPoXkOgvQq7TU+Z+99HJ5uvvd8Ycsol+9b061e7HLkxuvesWU7YnLJmv6Xyzr75tgGJT/5PmhoT9bUWuUde6dROXXt7nP3m9VkzerfKuOth6+9lIws2R6dTdb0u1TS3jN7Y0Bi+dd+AzuyJsceeWrkZSPPDnkq5F1Hng3yFMjLQp418mTIy0CeJfKkHDPPUwUf5FNW7zpzt4msmV7VpVjoFJH54s+wybYosiY/GnkGyGtCXhTy9JHXgLxI5Okhrx554cjTRV4t8gTI4/673HQLyTy6hWQe3UIyj24hmUe3kLSJbiFpE91CEjfdQhI39UyauKln0sTNdjBxsx1M3OxPysTN/qRM3OxPysRt5IM8NfLKkOeNPBXySpDniTwF8oqR54E8GfKKkOeGPOoGadpE3SBNm1zxhojxhgjxhvDwhojMkNeFvHjkmSJPjDwh8njIEyEvDnn/Ue6/yChuyA==", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=lighten", -1], ["all_mode=12", -1], ["c0_mode=lighten", 0], ["c2_mode=12", 2]] as const) {
  test(`bundled tblend applies adjacent-frame lighten with ${mode}`, async t => {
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
