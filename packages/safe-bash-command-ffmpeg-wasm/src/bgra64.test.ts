import assert from "node:assert/strict";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg n7.0.2 pixdesc.c: BGRA64 stores unsigned 16-bit B, G, R, A words.
// Three 4x2 frames include low bytes, distinct colors, and transparent/opaque alpha.
const pixels = Array.from({ length: 24 }, (_, i) => [
  (0x1234 + i * 1237) % 65536, (0x4567 + i * 2131) % 65536,
  (0x89ab + i * 3187) % 65536, i === 0 ? 0 : i === 1 ? 65535 : (0x00ef + i * 4051) % 65536
]);
const layouts = [
  ["bgra64le", [2, 1, 0, 3], true], ["bgra64be", [2, 1, 0, 3], false],
  ["rgba64le", [0, 1, 2, 3], true], ["rgba64be", [0, 1, 2, 3], false]
] as const;
const frames = layouts.map(([format, order, littleEndian]) => {
  const bytes = Buffer.from(pixels.flatMap(pixel => order.flatMap(channel => {
    const value = pixel[channel]!;
    return littleEndian ? [value & 255, value >> 8] : [value >> 8, value & 255];
  })));
  return { format, bytes };
});

async function run(input: Buffer, source: string, target: string, pipe: boolean, copy = false,
  options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const fs = createMemoryFuseFileSystem();
  const original = Buffer.from(input);
  const errors: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in.raw", input);
    const result = await createFfmpegCommand(options).execute({
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", source,
        "-video_size", "4x2", "-framerate", "4", "-i", pipe ? "pipe:0" : "/in.raw",
        ...(copy ? ["-c:v", "copy"] : ["-vf", "null"]), "-fps_mode", "passthrough",
        "-pix_fmt", target, "-f", "rawvideo", "/out.raw"],
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
    it(`copies three ${source.format} frames from ${pipe ? "13-byte stdin" : "file"}`, async () => {
      const result = await run(source.bytes, source.format, source.format, pipe, true);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.output, source.bytes);
    });

    for (const target of frames) {
      it(`preserves every bit from ${source.format} to ${target.format} through null from ${pipe ? "13-byte stdin" : "file"}`, async () => {
        const result = await run(source.bytes, source.format, target.format, pipe);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.output, target.bytes);
      });
    }
  }
}

for (const source of frames.slice(0, 2)) {
  it(`${source.format} retains the file byte limit`, async () => {
    const result = await run(source.bytes, source.format, source.format, false, false,
      { limits: { maxFileBytes: source.bytes.length - 1 } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /file write limit exceeded/);
  });

  it(`${source.format} retains the stdin byte limit`, async () => {
    const result = await run(source.bytes, source.format, source.format, true, false,
      { limits: { maxInputBytes: source.bytes.length - 1 } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /input limit exceeded/);
  });
}
