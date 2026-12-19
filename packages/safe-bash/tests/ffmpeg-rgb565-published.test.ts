import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 pixdesc.c: high-to-low RGB/BGR fields have 5, 6, 5 bits.
// Three 4x2 frames exercise distinct channels and every frame boundary.
const components = Array.from({ length: 24 }, (_, i) => [7 * i % 32, 11 * i % 64, 13 * i % 32]);
const rgba = Buffer.from(components.flatMap(([r, g, b]) => [
  r! * 8 + Math.floor(r! / 4), g! * 4 + Math.floor(g! / 16), b! * 8 + Math.floor(b! / 4), 255
]));
const frames = (["rgb565le", "rgb565be", "bgr565le", "bgr565be"] as const).map(format => ({
  format,
  bytes: Buffer.from(components.flatMap(([r, g, b]) => {
    const word = format.startsWith("rgb") ? r! * 2048 + g! * 32 + b! : b! * 2048 + g! * 32 + r!;
    return format.endsWith("le") ? [word % 256, Math.floor(word / 256)] : [Math.floor(word / 256), word % 256];
  }))
}));

async function run(input: Buffer, source: string, target: string, pipe = false, copy = false,
  options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const fs = createMemoryFuseFileSystem();
  const original = Buffer.from(input);
  const errors: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in.raw", input);
    const result = await createFfmpegCommand(options).execute({
      command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", source,
        "-video_size", "4x2", "-framerate", "4", "-i", pipe ? "pipe:0" : "/in.raw",
        ...(copy ? ["-c:v", "copy"] : ["-vf", "null"]), "-fps_mode", "passthrough",
        "-pix_fmt", target, "-f", "rawvideo", "/out.raw"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: pipe ? (async function* () {
        for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
      })() : toByteSource(""),
      stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.deepEqual(input, original);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original);
    return { ...result, stderr: Buffer.concat(errors).toString(),
      output: result.exitCode === 0 ? Buffer.from(await readFuseFile(fs, "/out.raw")) : undefined };
  } finally {
    await fs.destroy();
  }
}

for (const source of frames) {
  for (const pipe of [false, true]) {
    test(`bundled ffmpeg preserves ${source.format} from ${pipe ? "13-byte stdin" : "file"}`, async () => {
      for (const mode of ["copy", "null", "rgba"]) {
        const result = await run(source.bytes, source.format, mode === "rgba" ? "rgba" : source.format, pipe, mode === "copy");
        assert.equal(result.exitCode, 0, `${mode}: ${result.stderr}`);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.output, mode === "rgba" ? rgba : source.bytes, mode);
      }
    });
  }
  test(`bundled ffmpeg accepts ${source.format} output from RGBA`, async () => {
    const result = await run(rgba, "rgba", source.format);
    assert.equal(result.exitCode, 0, result.stderr);
    // RGBA conversion uses swscale color conversion and dithering; admission
    // is separate from the exact packed-input round trips above.
    assert.equal(result.output?.length, source.bytes.length);
  });
}

for (const pipe of [false, true]) {
  test(`bundled ffmpeg keeps RGB565 ${pipe ? "stdin" : "output"} byte limits`, async () => {
    const source = frames[0]!;
    const result = await run(source.bytes, source.format, source.format, pipe, false,
      { limits: pipe ? { maxInputBytes: source.bytes.length - 1 } : { maxFileBytes: source.bytes.length - 1 } });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(pipe ? "input limit exceeded" : "file write limit exceeded"), result.stderr);
  });
}
