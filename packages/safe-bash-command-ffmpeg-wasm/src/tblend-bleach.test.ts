import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=bleach.
const blended = inflateSync(Buffer.from("eJyN1PFHw1EUBfBJkskkk8nMzEwmSZJkkmRmZiaTyUwmSSYzMzOZTCZJkiSTmZlMJkkmk0wmMzMzmSRJJkmSmZmZ9L5sb975pf6A89zPu8fN+1XlqEWY2Rj/DJsEKc/I+uh70MhPuoZej/SdCbviafD5QMuL22QPu7P182VxYet+e7oas4pym5PfJ+a+tHeMZt+O57pvnMoXmt3X/FyuSos7NDtVOV3sz/omaPYjNN9z6x4u0eyhruNqTf64R7MztbOlgbxfRbNfkYXeOzImzQYMXdcOMibNqhsXKxIyJs22iDTbIpYcyJMgL4M8F/JkyMshz4M8BfIKyPMiT4m8IvJ8yGt/TZPY/pom0S9EXhJ5NuSJkJdCnh15YuSlkedEnhR5WeS5kSdHXv7vcrMtJO+xLSTvsS0k77EtJO+xLSSzsC0ks7AtJLOwLSSzMGvivptZE/fdFlwVH1cVx1VZcVUCXFVCg7wK8kLI0yGvhrwI8gzIayAvijwj8njIiyHPhDzmBnFE5gZxRDPeEC3ekCrekDDeEH0AeWrklZEXRJ4WeVXkhZGnR14def8o9y8v0Pk/", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=bleach", -1], ["all_mode=36", -1], ["c0_mode=bleach", 0], ["c2_mode=36", 2]] as const) {
  test(`tblend applies adjacent-frame bleach with ${mode}`, async t => {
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
