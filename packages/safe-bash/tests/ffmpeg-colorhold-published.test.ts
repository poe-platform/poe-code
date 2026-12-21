import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 output for four 8x6 frames, including fixed-point gray rounding.
const references = [
  { format: "rgba", depth: 8,
    coefficients: [[13, 29, 37], [43, 17, 23], [7, 61, 19], [31, 11, 47]],
    black: "690e25d796154640edca0a60bfbf2e707f4ad9146fa9dfccbccb1a0f1e3aa0da",
    red: "a030bc95057f37b905c0309f86eda09e67bfa7454dcc2ee0e37e749e886736cf" },
  { format: "rgba64le", depth: 16,
    coefficients: [[3013, 7029, 9037], [10043, 4017, 5023], [2007, 15061, 4019], [8031, 3011, 12047]],
    black: "57ad199274f7c0a8df197e0b3d9e289ea766b838a7d834261a7590e62b96f716",
    red: "dbbe7160b69ee207edb5bdeea2bf1a7c96fb30e7b37b25fbf26eb81673c631bd" }
] as const;

for (const reference of references) {
  test(`bundled colorhold preserves ${reference.format} color selection, alpha and frames`, async t => {
    const bytesPerSample = reference.depth / 8;
    const input = Buffer.alloc(8 * 6 * 4 * 4 * bytesPerSample);
    let offset = 0;
    for (let frame = 0; frame < 4; frame++) {
      for (let y = 0; y < 6; y++) {
        for (let x = 0; x < 8; x++) {
          for (const [cx, cy, ct] of reference.coefficients) {
            input.writeUIntLE((cx * x + cy * y + ct * frame) % 2 ** reference.depth, offset, bytesPerSample);
            offset += bytesPerSample;
          }
        }
      }
    }
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    for (const color of ["null", "black", "red"] as const) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", reference.format,
          "-video_size", "8x6", "-framerate", "4", "-i", "/in", "-vf",
          color === "null" ? "null" : `colorhold=color=${color}:similarity=0.5:blend=0`,
          "-fps_mode", "passthrough", "-pix_fmt", reference.format, "-bitexact", "-f", "rawvideo", "/out"],
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      if (color === "null") assert.deepEqual(output, input);
      else assert.equal(createHash("sha256").update(output).digest("hex"), reference[color], color);
      for (let alpha = 3 * bytesPerSample; alpha < input.length; alpha += 4 * bytesPerSample) {
        assert.equal(output.readUIntLE(alpha, bytesPerSample), input.readUIntLE(alpha, bytesPerSample));
      }
    }
  });
}
