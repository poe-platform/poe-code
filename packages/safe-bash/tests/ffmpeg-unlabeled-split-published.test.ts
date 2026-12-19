import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg binds an unlabeled split to the available video stream", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfmpegCommand();
  const input = Uint8Array.from({ length: 48 }, (_, index) =>
    20 + 60 * Math.floor(index / 16) + 3 * (index % 16));
  const expected = Uint8Array.from({ length: 96 }, (_, index) => {
    const frame = Math.floor(index / 32);
    const row = Math.floor((index % 32) / 8);
    const column = index % 8;
    return input[frame * 16 + row * 4 + (column < 4 ? 3 - column : column - 4)]!;
  });
  try {
    await writeFuseFile(fs, "/in.gray", input);
    const outputs: Uint8Array[] = [];
    for (const prefix of ["[0:v]", ""]) {
      const stderr: Uint8Array[] = [];
      const result = await command.execute({ command: command.name,
        args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "4x4", "-framerate", "3", "-i", "/in.gray",
          "-filter_complex", `${prefix}split[a][b];[a]hflip[c];[c][b]hstack`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      const output = await readFuseFile(fs, "/out.raw");
      assert.deepEqual(output, expected, prefix || "implicit input");
      outputs.push(output);
    }
    assert.deepEqual(outputs[0], outputs[1]);
  } finally {
    await fs.destroy();
  }
});
