import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=screen.
const blended = inflateSync(Buffer.from("eJyN1OtLFFEYBvC/IiIWkRBDIpYkRAyJJIooRJKWMKRIiihWDEMxKQyNRMMkw4wumGJaqJlopl3Uss1barlZ2sXSdV1zb+7O7uzO9XRmPs15/FB/wJx5f895zmu21g87I+4d5xrHXII/paA5oG7Mqn75g1Njjt3snw+RuNaPbonfW/LE7pGFA2WdM76tZ+7ZHBGyPffBiDPqTcpvWlOIparve1DddPTGq5+cGvtoclUMpV1s++SWIvsud9i9W07dGVrkybaz998vRUhiXoNfUTMrn88FlA1Hrr+gX5qaJ1aE4K4Lj6dWxfCeS+3TnricujcLYZJw+u47B0/M1nqfLGeUP5ulPzt8rfcbHbNp3CWs7SxsmfgjcruL6Zixx2sHfoVI/Mnbbxd4Qsf0yuLBK11f/IpyqKJH+7JhdDnqSz7/8MOKEEgtomOaipFHkDeLvCLkEeR9RV4B8gjyZpCXjzwVeXbk5SFPNWXXvJ7n1M0nbg3+DtMxpz1SdH/p088+WUq/2k3HtPYgLxV5YeR1Iy8FeSHkdSIvCXkc8jqQl4i8IPLakWf+d7nZFtLz2BbS89gW0vPYFtLz2BbSNrEtpG1iW0jjZltI42auSYubuSYtbqNDj9vo0OM2PlI9buMj1eM2PlI97rQ65MnIcyGvFnki8paRV4O8KPKcyKtGHo88B/Kq1vMMO0hrE7ODtDZV4g6RcIfYcIdYcIeI2ciTkDeMvCzkScizIc+CPBF5Q8j7j3L/BXAXNq0=", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=screen", -1], ["all_mode=20", -1], ["c0_mode=screen", 0], ["c2_mode=20", 2]] as const) {
  test(`bundled tblend applies adjacent-frame screen with ${mode}`, async t => {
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
