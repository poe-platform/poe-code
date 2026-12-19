import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg lut y matches c0 on three grayscale frames", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.from({ length: 48 }, (_, i) => 20 + 60 * Math.floor(i / 16) + 3 * (i % 16));
  const expected = input.map(value => Math.floor(value / 2));
  try {
    await writeFuseFile(fs, "/in.gray", input);
    for (const alias of ["c0", "y"]) {
      const errors: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "4x4", "-framerate", "3", "-i", "/in.gray", "-vf", `lut=${alias}=val/2`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), expected);
    }
    assert.deepEqual(await readFuseFile(fs, "/in.gray"), input);
  } finally {
    await fs.destroy();
  }
});
