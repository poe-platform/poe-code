import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2: G,B,R histogram order ties frames 1 and 3 in the first batch.
// R,G,B summation rounds frame 1's error upward and incorrectly selects frame 3.
const frames = [
  "8a7e8a8a8a8a7e7ee625959595e69595c9cb3c3c3ceeeec9",
  "7e36827e8a827e82e6e6959595e6e695eecb3ceeee3c3ccb",
  "82828a8282828236e69b9b259b9b95253cc93cee3c3ceec9",
  "8a828a8a8a7e3682e6959b959525e695eec9c9c9eeeecbcb",
  "367e8a8a7e7e7e8ae6e6952525e69b9bcb3cc93ceecb3c3c",
  "8a368a367e7e367e25e69b9b259b9595c9c93c3ccb3ccbee",
  "7e7e7e367e8a36829be69be695e69595ee3ceeeecbeeeec9"
].map(hex => Buffer.from(hex, "hex"));

for (const [filter, selected] of [
  ["null", [0, 1, 2, 3, 4, 5, 6]],
  ["thumbnail=n=5:log=quiet", [1, 5]],
  ["thumbnail=n=5:log=quiet,select=eq(t\\,0.25)+eq(t\\,1.25)", [1, 5]]
] as const) {
  test(`bundled ffmpeg preserves GBR frame bytes and selection through ${filter}`, async () => {
    const input = Buffer.concat(frames);
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gbrp",
          "-video_size", "4x2", "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "gbrp", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(selected.map(i => frames[i]!)));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
