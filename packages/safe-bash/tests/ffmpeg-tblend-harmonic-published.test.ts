import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=harmonic.
const blended = inflateSync(Buffer.from("eJwTskpoXXWeQcw2uWPtJVZJh7QDzxj1QirnHX7JZhhes/DYG+6s/i03hRU9cidtvyuh4l0wdZeARVzzirOfRawT21ZfYBS3S9n3RFUnqHzOwefM+qFV84+84sjo3XSdX941e8LWW6JKnnmTd/CaxTQuO/1R0DK+ZeW5L6I2SXseKWoFlM7a/5RBN7hi7qEXrGndG65yyzpn9m2+IajgljNxG7dJVP2Sk+/5zWOblp/5JGSVsOuBnLpf8Yy9j5W1A8tmA52Z0rnuMruUY3rPxmu8ci5AZ3IYRdQuOv6WxzS6YempD0Bn7rgnpepTOG33Q3kN/5KZQGcmta+5yCxhn9q1/gqnjBPQmawu6N77gO69mejec0L33jt0701H954DuvfeoHtvKrr37NC99wrde5PRvWeD7r0XrAZh1QuOvuY0jqxbfALozInb7ogpe+VP2XlfRs23COhMqxJ078mge+8EuveK0L0nie69Y+jeK0D3nji6946gey8P3Xui6N47hO69HHTvCRFO3KipEGgeaioEmoeaCoHmoaZCoHmoqRCYmlBTITA1oaZCYHCjpkJgcKNEEyi4UaIJFNzI/gAHN7I/wMGNnEnBwY2cScHBjZxJwcEtH4XuPTl0761D914Euvek0L23Bt17YejeE0P33ip074Wge08Y3Xsr0L0XhO49lDIIlJpQyiBQagpAL0NuopchzehliA56GXLdAN17d9C914ruPT10791E914zuvd00L13Hd17jejeIyJxAwCps7n1", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=harmonic", -1], ["all_mode=35", -1], ["c0_mode=harmonic", 0], ["c2_mode=35", 2]] as const) {
  test(`bundled tblend applies adjacent-frame harmonic with ${mode}`, async t => {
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
