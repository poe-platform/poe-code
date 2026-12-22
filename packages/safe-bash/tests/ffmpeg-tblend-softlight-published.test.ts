import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=softlight.
const blended = inflateSync(Buffer.from("eJyN1P1LU1EYB3C7q7u8uOGGk+vLqoGyCUoOEjIwmNDADAsSzMBBKWiCJmRBL9ALlLTAlAQVExxolFRUFBgoJooDI3GiKBWKojgMZWNy4XKIeu796Z7vL/UH3HOfz/d8zyO6q9ontpPMeRc7p3cEqSDwQ92X4b/9fkUVnKfvfVpnprrns/FUa9GVUCSRbituHloUcyqD49HfoufC08lfScn5Nd+VXLn05tufqpDpv/NhVRUu936NpViO1ffPJey2442heZPrXNvoFhNzK598if4xe6qXlcMO3/XX2s9O3XpHPwt0z+wetHhr+77FrdaihoGI6UjFw8+b7EDO+cdjUSa6qxaVLEfJtVfLiivdd+MNfVnzLLyzXzp6qWcmJlm8NKbgLL8/QhO7zj4a3WQ05vyebD9x9cWS4nScbB2mMas7prSJA13hXVEqpDEFL/IY8oaRV4g8hryXyCtAHkPeEPLykaciL4Q8D/JUIbvs7sc1Jhw682Bkg74ciCTSbMVNgwt7mfaSFhrT3Yo8CXkbyGtBnoS8deQ1Iy8ZeavIa0SeGXkryGtAnvjvcvMtpPP4FtJ5fAvpPL6FdB7fQmoT30JqE99CiptvIcXNXZMWN3dNWtxGhx630aHHbXyketzGR6rHbXyketyWCuRlIS+MvHLkycibQl4Z8tKQN4E8P/JSkTeOvFLkcTtIaxO3g7Q2+XCHxHGHBHGHyLhDYtnISyCvHXkZyIsjL4g8GXkx5LUh7z/K/ReN8c4b", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=softlight", -1], ["all_mode=21", -1], ["c0_mode=softlight", 0], ["c2_mode=21", 2]] as const) {
  test(`bundled tblend applies adjacent-frame softlight with ${mode}`, async t => {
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
