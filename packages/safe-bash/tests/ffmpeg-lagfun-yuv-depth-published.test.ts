import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded from the FFmpeg n7.0.2 vf_lagfun.c recurrence using Python
// struct binary32 arithmetic and round-to-even, independently of this command.
// Hash every output byte to cover full-depth samples and odd-size chroma planes.
for (const [layout, depth, width, height, options, expected] of [
  [420, 10, 4, 2, "decay=0.5:planes=15:enable='1'",
    "0767dc648d76ad70506a4686c6493a1fab893ce892cbae53039eef8f71af1354"],
  [420, 10, 5, 3, "decay=0.95:planes=2:enable='mod(n,2)'",
    "dc52584ff0833a968a6cf7d13eb5da94b8a52531de6c7aadce763a8ef922dd84"],
  [420, 10, 5, 3, "decay=0.5:planes=5:enable='gte(n,4)'",
    "f43275c5229e91fea337e0f7e1930a349ddc576dfed2b2e62054b796a570112a"],
  [420, 16, 4, 2, "decay=0.5:planes=15:enable='1'",
    "ff9b8766ee178c18e70c3f0ac6c5e6d8063a630f23013d38ba64b2c1c9a941b3"],
  [420, 16, 5, 3, "decay=0.95:planes=2:enable='mod(n,2)'",
    "36a955177b125a54558ded387b2e1c15f87035dbbbf207d9f61404c7ecefedc0"],
  [420, 16, 5, 3, "decay=0.5:planes=5:enable='gte(n,4)'",
    "9c78ddbef34170fb19cb1a05772e0a7c7c0be430f7e2dafa935d5c4a1ac776ad"],
  [444, 10, 4, 2, "decay=0.5:planes=15:enable='1'",
    "6fec79c870ff5849c8e908f4a438e12ddfe8ff024d990fc968bfa8091f5ba6d6"],
  [444, 10, 5, 3, "decay=0.95:planes=2:enable='mod(n,2)'",
    "9f8106663a88508fa7cfda8eb60a9d07d55fba429b708e17573cf18b08740b84"],
  [444, 10, 5, 3, "decay=0.5:planes=5:enable='gte(n,4)'",
    "de7dea67f907c80ecde9a130ed693c0bcdbd6651dfe8ce7700b2f93884e97dae"],
  [444, 16, 4, 2, "decay=0.5:planes=15:enable='1'",
    "d47bcbfe120e59888fd0e267680d82697b8931cd82b386342c0bdf6fd4dcc711"],
  [444, 16, 5, 3, "decay=0.95:planes=2:enable='mod(n,2)'",
    "575220372ab3729ca393e3fd7f61ce1a43e1d407c8cca32bc9eb6ffa2a52f2cc"],
  [444, 16, 5, 3, "decay=0.5:planes=5:enable='gte(n,4)'",
    "f02ad8878614a9971924548eea2ee136565daf38725c6e420863447314a1b924"]
] as const) {
  test(`bundled lagfun preserves YUV${layout} ${depth}-bit samples (${width}x${height}, ${options})`, async () => {
    const format = `yuv${layout}p${depth}le`;
    const chromaSize = layout === 420 ? Math.ceil(width / 2) * Math.ceil(height / 2) : width * height;
    const sizes = [width * height, chromaSize, chromaSize];
    const half = 2 ** (depth - 1) - 1;
    const input = Buffer.concat(Array.from({ length: 7 }, (_, frame) => sizes.map((size, plane) => {
      const bytes = Buffer.alloc(size * 2);
      for (let i = 0; i < size; i++) {
        const sample = frame === 0 || frame === 3
          ? (i * 31 + plane * 51 + 13) % half + half : (i * 3 + plane * 7 + frame) % 19;
        bytes.writeUInt16LE(sample, i * 2);
      }
      return bytes;
    })).flat());
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const errors: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw",
          "-vf", `lagfun=${options}`, "-fps_mode", "passthrough", "-pix_fmt", format,
          "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), "");
      const output = await readFuseFile(fs, "/out.raw");
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
    } finally {
      await fs.destroy();
    }
  });
}
