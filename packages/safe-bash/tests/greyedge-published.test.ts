import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Equal RGB illumination must remain neutral through the bundled command.
test("bundled greyedge preserves neutral gray across threaded frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from(Array.from({ length: 8 * 6 * 12 * 3 }, (_, i) => {
    const pixel = Math.floor(i / 3);
    return 32 + (13 * (pixel % 8) + 29 * (Math.floor(pixel / 8) % 6) +
      37 * Math.floor(pixel / 48)) % 193;
  }));
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-filter_threads", "2", "-f", "rawvideo",
      "-pixel_format", "rgb24", "-video_size", "8x6", "-framerate", "4", "-i", "/in",
      "-vf", "greyedge=difford=0:minknorm=1:sigma=0", "-fps_mode", "passthrough",
      "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
});
