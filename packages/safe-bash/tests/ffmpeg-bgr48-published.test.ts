import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Three 4x2 frames. FFmpeg's BGR48 layout stores unsigned B, G, R words;
// the first pixel must become RGBA64 [93, 61, 37, 65535], without rounding.
const pixels = Array.from({ length: 24 }, (_, i) => [
  (37 + i * 7013) % 65536, (61 + i * 4051) % 65536, (93 + i * 2003) % 65536
]);
function words(values: number[]): Buffer {
  const bytes = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => bytes.writeUInt16LE(value, i * 2));
  return bytes;
}
const bgr = words(pixels.flat());
const rgb = words(pixels.flatMap(([b, g, r]) => [r!, g!, b!]));
const rgba = words(pixels.flatMap(([b, g, r]) => [r!, g!, b!, 65535]));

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

for (const [format, input] of [
  ["bgr48le", bgr], ["bgr48be", Buffer.from(bgr).swap16()],
  ["rgb48le", rgb], ["rgb48be", Buffer.from(rgb).swap16()]
] as const) {
  for (const pipe of [false, true]) {
    test(`bundled ffmpeg preserves ${format} from ${pipe ? "13-byte stdin" : "file"}`, async () => {
      for (const mode of ["copy", "null", "rgba64le"]) {
        const result = await run(input, format, mode === "rgba64le" ? mode : format, pipe, mode === "copy");
        assert.equal(result.exitCode, 0, `${mode}: ${result.stderr}`);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.output, mode === "rgba64le" ? rgba : input, mode);
      }
    });
  }
}

for (const littleEndian of [false, true]) {
  const format = littleEndian ? "bgr48le" : "bgr48be";
  const input = littleEndian ? bgr : Buffer.from(bgr).swap16();
  test(`bundled ffmpeg converts ${format} word order and synthesizes opaque alpha`, async () => {
    for (const [target, expected] of [
      [littleEndian ? "bgr48be" : "bgr48le", Buffer.from(input).swap16()],
      ["rgba64be", Buffer.from(rgba).swap16()]
    ] as const) {
      const result = await run(input, format, target);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, expected);
    }
  });
  test(`bundled ffmpeg writes ${format} from canonical RGBA64 without losing low bits`, async () => {
    const result = await run(rgba, "rgba64le", format);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, input);
  });
}

test("bundled ffmpeg keeps the BGR48 file byte limit", async () => {
  const result = await run(bgr, "bgr48le", "bgr48le", false, false,
    { limits: { maxFileBytes: bgr.length - 1 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /file write limit exceeded/);
});

test("bundled ffmpeg keeps the BGR48 stdin byte limit", async () => {
  const result = await run(bgr, "bgr48le", "bgr48le", true, false,
    { limits: { maxInputBytes: bgr.length - 1 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /input limit exceeded/);
});
