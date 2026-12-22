import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=multiply128.
const blended = inflateSync(Buffer.from("eJyNlL9LQlEUx99fc9/z9y9UFFFEREQEEUEEQQJBEARBEAQHIWgIGhqChoaGhoYGhxaHBpeGlpaGlpaWlpaWFofT9z6CvF+H23K/993DPZzPOd/7eqq+FXHaqvUMaaiuyDKaPheRWSh3BRkffSFQDIyxd3KhmcjArW7w0VWNRxy1VBtrPHmKo0UkcwGZ9j9wVPaG35BCcCIy9MprBPpu7QHSUU0EkvFj7Fex1Blk3n3DUdUdfEJK3mgn40DxFoEjt3IP6ak6AunoUleRSJxAlu0X7Ouq9w6puChzGsxfIzDySnfil4lANjzXV1KxlZbmk15U5xVSc1Hm3LXiCeO5VjxhPGXFE8ZTVjxhPHWIF85eIjAJFm5El7lDIB+c6iuZyEJfWTFezYq3YLwG4wnjzRivxXjCeBPG6zCeMN6I8Xp2c5su1PmMMSGf6ULkM12o8xljgptMF8JNpgt1u40xod3GmHS7jTH57d7j8Nu9z+G3e9/Fv+3+e6R+u/cfqd/ucpHxHMYTxssznsN4wnhZxnMYTxgvzXgO4wnjJRnPcLEu0/gHaTfF+ZEJ/0MO8fiRSdiKt2W8qBVvw3hxK96a8f5h7h8dY3PS", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=multiply128", -1], ["all_mode=29", -1], ["c0_mode=multiply128", 0], ["c2_mode=29", 2]] as const) {
  test(`bundled tblend applies adjacent-frame multiply128 with ${mode}`, async t => {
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
