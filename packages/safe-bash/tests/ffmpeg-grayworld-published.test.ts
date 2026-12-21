import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Acceptance coverage only: grayworld's LAB round trip is not a gray identity.
// No independently verified full-pixel oracle is available for these fixtures.
for (const [width, height, frames] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  for (const filter of ["null", "grayworld"]) {
    test(`bundled ${filter} accepts RGB frames at ${width}x${height}/${frames}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(Array.from({ length: width * height * frames * 3 }, (_, i) => {
        const pixel = Math.floor(i / 3);
        const x = pixel % width;
        const y = Math.floor(pixel / width) % height;
        const frame = Math.floor(pixel / (width * height));
        return 32 + (13 * x + 29 * y + 37 * frame) % 193;
      }));
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "rgb24",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, width * height * frames * 3);
      if (filter === "null") assert.deepEqual(output, input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    });
  }
}
