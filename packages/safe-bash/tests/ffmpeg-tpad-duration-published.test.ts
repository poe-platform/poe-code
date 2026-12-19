import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 vf_tpad.c rescales integer microseconds with nearest/ties-away
// rounding: 50050 us * 30000 / (1000000 * 1001) is exactly 1.5 frames.
const pictures = ["3980c70f", "f0387fc6", "a8ef377e"];

for (const side of ["start", "stop"]) {
  for (const mode of ["clone", "add"]) {
    for (const [duration, count] of [["0.050049", 1], ["0.05005", 2], ["0.050051", 2], ["0", 3]] as const) {
      test(`bundled ffmpeg tpad ${side} ${mode} rounds ${duration} seconds at 30000/1001 fps`, async () => {
        const fs = createMemoryFuseFileSystem();
        const input = Buffer.from(pictures.join(""), "hex");
        const errors: Uint8Array[] = [];
        try {
          await writeFuseFile(fs, "/in.raw", input);
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "gray",
              "-video_size", "2x2", "-framerate", "30000/1001", "-i", "/in.raw", "-vf",
              `tpad=${side}=3:${side}_duration=${duration}:${side}_mode=${mode},showinfo`,
              "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out.raw"],
            fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: new AbortController().signal,
            stdout: { async write() {} },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          });
          const stderr = Buffer.concat(errors).toString();
          assert.equal(result.exitCode, 0, stderr);
          const padding = (mode === "add" ? "00000000" : pictures[side === "start" ? 0 : 2]!).repeat(count);
          const expected = side === "start" ? padding + pictures.join("") : pictures.join("") + padding;
          assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), expected);
          const timestamps = stderr.split("\n").filter(line => line.includes(" pts:"))
            .map(line => Number(line.split(" pts:")[1]!.trimStart().split(" ")[0]));
          assert.deepEqual(timestamps, Array.from({ length: pictures.length + count }, (_, index) => index), stderr);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
