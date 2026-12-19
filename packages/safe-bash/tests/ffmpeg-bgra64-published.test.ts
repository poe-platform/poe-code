import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const littleEndian of [false, true]) {
  test(`bundled ffmpeg preserves BGRA64 ${littleEndian ? "LE stdin" : "BE file"} component bits`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.alloc(192);
    const expected = Buffer.alloc(192);
    for (let pixel = 0; pixel < 24; pixel++) {
      const values = [37 + pixel * 701, 61 + pixel * 405, 93 + pixel * 2003, 131 + pixel * 1013];
      for (let channel = 0; channel < 4; channel++) {
        const offset = pixel * 8 + channel * 2;
        if (littleEndian) input.writeUInt16LE(values[channel]!, offset);
        else input.writeUInt16BE(values[channel]!, offset);
        expected.writeUInt16LE(values[channel < 3 ? 2 - channel : channel]!, offset);
      }
    }
    const original = Buffer.from(input);
    const errors: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", littleEndian ? "bgra64le" : "bgra64be",
          "-video_size", "4x2", "-framerate", "4", "-i", littleEndian ? "pipe:0" : "/in.raw",
          "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", "rgba64le", "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: littleEndian ? (async function* () {
          for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
        })() : toByteSource(""),
        stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original);
      assert.deepEqual(input, original);
    } finally {
      await fs.destroy();
    }
  });
}
