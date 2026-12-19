import assert from "node:assert/strict";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg n7 full-range COPY816 replicates bytes; vf_lut caps Gray16 at 255 << 8.
const samples = [0, 1, 2, 127, 128, 253, 254, 255, 255, 254, 253, 128, 127, 2, 1, 0];
for (const format of ["gray16le", "gray16be", "gray"]) {
  for (const [filter, increment] of [
    ["null", undefined], ["lut=c0=val", 0], ["lut=c0=val+1", 1],
    ["lut=c0=val+1:enable=0", undefined]
  ] as const) {
    for (const inputFormat of format === "gray" ? ["gray"] : ["gray", format]) {
      it(`${inputFormat} to ${format} retains full-range samples through ${filter}`, async () => {
        const source = Buffer.from(inputFormat === "gray" ? samples : samples.flatMap(value => [value, value]));
        const expected = Buffer.alloc(samples.length * (format === "gray" ? 1 : 2));
        samples.forEach((value, index) => {
          const expanded = format === "gray" ? value : value * 257;
          const sample = increment === undefined ? expanded : Math.min(format === "gray" ? 255 : 65280, expanded + increment);
          if (format === "gray") expected[index] = sample;
          else if (format === "gray16le") expected.writeUInt16LE(sample, index * 2);
          else expected.writeUInt16BE(sample, index * 2);
        });
        const fs = createMemoryFuseFileSystem();
        let stderr = "";
        try {
          await writeFuseFile(fs, "/in", source);
          const result = await createFfmpegCommand().execute({
            args: ["-v", "error", "-f", "rawvideo", "-pix_fmt", inputFormat, "-s", "4x2", "-r", "5",
              "-i", "/in", "-vf", `format=${format},${filter}`, "-fps_mode", "passthrough",
              "-pix_fmt", format, "-f", "rawvideo", "/out"],
            command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: toByteSource(""),
            stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), source);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
