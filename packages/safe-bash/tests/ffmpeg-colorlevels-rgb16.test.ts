import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [format, channels] of [["rgb48le", 3], ["rgba64le", 4]] as const) {
  for (const pipe of [false, true]) {
    it(`bundled colorlevels retains ${format} precision from ${pipe ? "13-byte stdin" : "a file"}`, async () => {
      const input = Buffer.alloc(3 * 8 * channels * 2);
      for (let sample = 0; sample < input.length / 2; sample++) input.writeUInt16LE((sample * 8191) % 65536, sample * 2);
      const inverted = Buffer.from(input);
      for (let offset = 0; offset < input.length; offset += channels * 2) inverted.writeUInt16LE(65535 - input.readUInt16LE(offset), offset);
      const fs = createMemoryFuseFileSystem();
      try {
        if (!pipe) await writeFuseFile(fs, "/in", input);
        for (const [filter, expected] of [["colorlevels", input], ["colorlevels=romin=1:romax=0", inverted]] as const) {
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
              "-video_size", "4x2", "-framerate", "4", "-i", pipe ? "pipe:0" : "/in",
              "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
            stdin: (async function* () {
              if (pipe) for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
            })(),
            stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
        }
      } finally {
        await fs.destroy();
      }
    });
  }
}
