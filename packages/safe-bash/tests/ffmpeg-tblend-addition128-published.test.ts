import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=addition128.
const blended = inflateSync(Buffer.from("eJyN1HFEnVEYBvAnSZIkM5Mkk8lkMkkmyWQySTKTSTKZzJUkSZLruq7ruq4kySTJJJlkkplJZmZmZiZzTSaTJEmSSZKn93x/fef5p/31Xt/57nF+7/ecF2jOZBkBHk/94SDy2kmgenjTlftjn610LhwyihvdSydMoLR35QxoSm259UcTv9mPnFZyClWDH9yjeyMfrTyZ2+cYip+9PmIMN3uWT4GGxA+3/jD9y5WWC06gsv+d+313aMNK+6tdjqDw6fwBx1HStXgM1Me+ufXG5E9Xms+YRsXLtUtO4s7Ae3vUOr3DIeR3zO5xFEV2TKB2/It790H8uytNp0yi7MXqOTO4HVm3Y7ZMbnMAuW0zfzmMAjtm8D+PR+WtK69AeVTeW+XlKY/KW1FejvKovGXlQXn2Us3oJ/duXfSrK4vHjOPW8zf/mEJ5nx0TEeVBeVRen/KgPCqvV3lQHpXXozwoj8rrUh6uD7efQtvPT6Ht56fQ9vNTaPv5KbQ0+Sm0NPkptHb7KbR2e5/Jtdv7TK7dYUfQ7rAjaHf4kgbtDl/SoN3hSxq0Wy9ZJptW3o7yapWXVN628mqUF1deVnnVyosqb0t5VcrzZpBLkzeDXJoqdYZQZ0hKZwh0hhDKo/IyyoPyqLyU8qA8Ki+hvP8I9xWsSvkm", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=addition128", -1], ["all_mode=grainmerge", -1], ["all_mode=28", -1], ["c0_mode=addition128", 0], ["c0_mode=grainmerge", 0], ["c2_mode=28", 2]] as const) {
  test(`bundled tblend applies adjacent-frame addition128 with ${mode}`, async t => {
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
