import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output for three 16x12 YUV444P frames at 4 fps.
for (const [variable, expected] of [
  ["out_w", "4f6104605cb690487e785a3975ce50cb3877148c835f26b509fc5ac9220feef7"],
  ["ow", "4f6104605cb690487e785a3975ce50cb3877148c835f26b509fc5ac9220feef7"],
  ["out_h", "08392c55c34ea8c50eef6b6d1d2f67be7069469b3bd9916ccc60eb398b1b3429"],
  ["oh", "08392c55c34ea8c50eef6b6d1d2f67be7069469b3bd9916ccc60eb398b1b3429"]]) {
  test(`bundled rotate resolves default ${variable} in its angle`, async () => {
    const output = await rotate(`angle=${variable}*0.2:bilinear=0`);
    assert.equal(output.byteLength, 3 * 16 * 12 * 3);
    assert.equal(createHash("sha256").update(output).digest("hex"), expected);
  });
}

for (const [width, height] of [["out_w", "out_h"], ["ow", "oh"]]) {
  test(`bundled rotate resolves configured ${width}/${height} before each frame angle`, async () => {
    // Width must be evaluated again after height resolves to 8.
    const dimensions = `:${width}=${height}+4:${height}=8:bilinear=0`;
    const expected = await rotate(`angle=12*0.2+8*0.1+n/10+t/5${dimensions}`);
    const actual = await rotate(`angle=${width}*0.2+${height}*0.1+n/10+t/5${dimensions}`);
    assert.equal(actual.byteLength, 3 * 12 * 8 * 3);
    assert.deepEqual(actual, expected);
  });
}

async function rotate(options: string): Promise<Uint8Array> {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", Uint8Array.from({ length: 3 * 16 * 12 * 3 }, (_, i) => (17 * i + 11) % 256));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "16x12",
        "-framerate", "4", "-i", "/in", "-vf", `rotate=${options}`,
        "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    return await readFuseFile(fs, "/out");
  } finally {
    await fs.destroy();
  }
}
