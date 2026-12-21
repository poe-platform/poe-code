import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg ELBG replaces RGB checkerboards with their one-codeword centroid", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const width = 8, height = 6, frames = 4;
  const input = Buffer.alloc(width * height * frames * 3);
  for (let frame = 0; frame < frames; frame++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = ((frame * height + y) * width + x) * 3;
        input.set((x + y + frame) % 2 ? [254, 192, 128] : [0, 64, 128], offset);
      }
    }
  }
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in",
      "-vf", "elbg=codebook_length=1:nb_steps=2:seed=42", "-fps_mode", "passthrough",
      "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  // FFmpeg 7.0.2 recording and exact channel means agree on RGB (127, 128, 128).
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
    Buffer.alloc(input.length).fill(Buffer.from([127, 128, 128])));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
