import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 output: left-eye extraction from right-first frame pairs.
for (const [pixelFormat, order, input, expected, checksums] of [
  ["gbrp", "ml", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f41484f56545b6269676e757c7a81888f4c535a615f666d7472798087858c939a363d444b4950575e5c636a716f767d84666d747b7980878e8c939aa19fa6adb471787f86848b9299979ea5acaab1b8bf5b6269706e757c8381888f96949ba2a98b9299a09ea5acb3b1b8bfc6c4cbd2d9969da4aba9b0b7bebcc3cad1cfd6dde480878e95939aa1a8a6adb4bbb9c0c7ce", "41484f56545b6269676e757c7a81888f4c535a615f666d7472798087858c939a363d444b4950575e5c636a716f767d848b9299a09ea5acb3b1b8bfc6c4cbd2d9969da4aba9b0b7bebcc3cad1cfd6dde480878e95939aa1a8a6adb4bbb9c0c7ce", [3579515776, 694755680]]
] as const) {
  test(`bundled ffmpeg stereo3d ar:${order} preserves ${pixelFormat} alternating-frame pixels and timing`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", Buffer.from(input, "hex"));
      for (const format of ["rawvideo", "framecrc"]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg",
          args: ["-hide_banner", "-nostats", "-v", "info", "-y", "-f", "rawvideo", "-pix_fmt", pixelFormat,
            "-s", "4x4", "-r", "4", "-i", "/in", "-vf", `stereo3d=in=ar:out=${order}`,
            "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        if (format === "rawvideo") {
          assert.deepEqual(output, Buffer.from(expected, "hex"));
        } else {
          const lines = output.toString().trim().split("\n");
          assert.ok(lines.includes("#dimensions 0: 4x4"), output.toString());
          assert.ok(lines.includes("#tb 0: 1/2"), output.toString());
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
            checksums.map((checksum, index) => [0, index, index, 1, 48, checksum]));
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), Buffer.from(input, "hex"));
    } finally {
      await fs.destroy();
    }
  });
}
