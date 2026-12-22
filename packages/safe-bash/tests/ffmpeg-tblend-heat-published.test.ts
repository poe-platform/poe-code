import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=heat.
const blended = inflateSync(Buffer.from("eJyNlE0oRFEcxc9mNjY2NrOxsbCxsLGwsLCwsLBQFhakLJRSSimllJrUlJSUpCRpkiRJIpGICBnf8v01zDA+x7yZMd7gf5/Nu8fi2bzb695z7/937rl/AF7/G4C0zt1IP+C+S8pPzVzoU4b6xbCJnIGTmAHkD53HTaBo9EomPBsvXzK0bylleiD5DVTNBJWkdv7eRFbfkfEE5A6exhJAwfCFTLSsPadkaNt8FaXr5kMk5VO36rDqWTnM3XMQlWXZ/cdGBMjznclE08qTkrSuv6jhKiHC0omAUlZMS5npXXvv80Bm72E0CFWmLGpYkoqB5lXrsIuEfIvHrpWkbFLKdHVsRyqBjO799x2oMvEHL8V4k454KcYbd8QzGW/UEc9kvGHGA+OpiusWHpSkcflRFvvO4lJS4cilOqxEyvy1xY4HxntkvBLGA+OFGa+I8cB494xXwHhgvBDj5TEenMOtX5Psp6dQ9tNTaO1nvybZT0+hpElPoaRJT6HYradQ7NauSdmtXZOy285h2W3nsOy2P1LLbvsjtey2p9iymx+Z1//FeHuOeCnG23bESzKe3xHPYLwNRzytB6k0aT3IShP3kBj3EA/3EHAPMcB4ccbzMh4YL8Z4HsYD4xmM18J4/wj3D9Ou1rk=", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=heat", -1], ["all_mode=30", -1], ["c0_mode=heat", 0], ["c2_mode=30", 2]] as const) {
  test(`bundled tblend applies adjacent-frame heat with ${mode}`, async t => {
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
