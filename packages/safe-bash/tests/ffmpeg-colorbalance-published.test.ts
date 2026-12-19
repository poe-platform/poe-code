import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Low RGB/alpha bits, with recorded FFmpeg n7.0.2 float32 colorbalance reference output.
const source = "7b00c90115034d01ba1f5015da35a61cf93ed7289f68ff37385e5e3c649b5853777de54f29ceb16eb69c6c63ee000a8af5bbf376b33363a534db7a8a7866bcc0";
const balanced = "f824000000004d01952595259525a61cbb48bb48bb48ff37d247f825cab1585311677f398fe4b16e19969b308b070a8a8fa58d60194a63a533c979784481bcc0";

for (const pipe of [true, false]) {
  test(`bundled colorbalance retains 16-bit RGB and alpha through ${pipe ? "LE stdin identity" : "BE file lightness preservation"}`, async () => {
    const input = Buffer.from(source, "hex");
    const expected = Buffer.from(pipe ? source : balanced, "hex");
    if (!pipe) { input.swap16(); expected.swap16(); }
    const fs = createMemoryFuseFileSystem();
    const errors: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const format = pipe ? "rgba64le" : "rgba64be";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "4x2", "-framerate", "4", "-i", pipe ? "pipe:0" : "/in.raw",
          "-vf", pipe ? "colorbalance" : "colorbalance=rs=0.4:gm=-0.35:bh=0.25:pl=1",
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: pipe ? (async function* () {
          for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
        })() : toByteSource(""),
        stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
    } finally {
      await fs.destroy();
    }
  });
}
