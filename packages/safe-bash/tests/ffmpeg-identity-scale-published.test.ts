import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const format of ["rgb48le", "rgba64be"]) {
  test(`bundled ffmpeg preserves ${format} through identity neighbor scaling`, async () => {
    const fs = createMemoryFuseFileSystem();
    const littleEndian = format.endsWith("le");
    const input = Buffer.alloc(3 * 5 * 3 * (littleEndian ? 6 : 8));
    for (let i = 0; i < input.length / 2; i++) {
      const value = (0x1234 + i * 317) % 65536;
      if (littleEndian) input.writeUInt16LE(value, i * 2);
      else input.writeUInt16BE(value, i * 2);
    }
    const original = Buffer.from(input);
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "5x3", "-framerate", "4", "-i", littleEndian ? "/in.raw" : "pipe:0",
          "-vf", "scale=iw:ih:flags=neighbor", "-fps_mode", "passthrough", "-pix_fmt", format,
          "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {
          if (!littleEndian) {
            for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
          }
        })(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), original);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original);
      assert.deepEqual(input, original);
    } finally {
      await fs.destroy();
    }
  });
}
