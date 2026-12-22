import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: limited-range BT.601, four solid planar frames.
const planes = [[16, 128, 128], [235, 128, 128], [91, 83, 184], [140, 176, 95]];
const colors = [[0, 0, 0, 255], [255, 255, 255, 255], [177, 59, 0, 255], [92, 152, 241, 255]];

for (const width of [4, 8, 16]) {
  for (const filter of ["null", "scale=iw:ih"]) {
    it(`rounds direct YUV444 to RGBA at ${width}x${width} with ${filter}`, async () => {
      const pixels = width * width;
      const input = Buffer.concat(planes.flatMap(frame => frame.map(value => Buffer.alloc(pixels, value))));
      const expected = Buffer.concat(colors.map(color => Buffer.alloc(pixels * 4, Buffer.from(color))));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          fs,
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
            "-video_size", `${width}x${width}`, "-framerate", "4", "-i", "/in", "-vf", filter,
            "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      } finally { await fs.destroy(); }
    });
  }
}
