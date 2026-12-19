import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 avf_concat.c estimates a video segment's endpoint from its
// last PTS and frame count. A single frame at PTS zero advances by zero.
const second = Buffer.from("5f6076778d8e", "hex");
const cases = [
  { name: "one-frame first segment", first: "0304", timestamps: [0, 0, 250000, 500000],
    checksums: ["0x000a0007", "0x011e00bf", "0x016300ed", "0x01a8011b"] },
  { name: "three-frame first segment", first: "03041a1b3132", timestamps: [0, 250000, 500000, 750000, 1000000, 1250000],
    checksums: ["0x000a0007", "0x004f0035", "0x00940063", "0x011e00bf", "0x016300ed", "0x01a8011b"] }
];

for (const { name, first, timestamps, checksums } of cases) {
  for (const format of ["framecrc", "rawvideo"]) {
    test(`concat preserves ${format} for ${name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(first, "hex");
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", second);
      const stderr: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", ...["/in", "/in2"].flatMap(path => [
          "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x1", "-framerate", "4", "-i", path
        ]), "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[out]", "-map", "[out]",
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-enc_time_base", "1/1000000", "-f", format, "/out"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      if (format === "rawvideo") {
        assert.deepEqual(output, Buffer.concat([input, second]));
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/1000000"), output.toString());
        assert.deepEqual(lines.filter(line => !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim())),
        timestamps.map((pts, index) => ["0", String(pts), String(pts), "250000", "2", checksums[index]]));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), second);
    });
  }
}
