import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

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

async function run(input: Buffer, source: string, target: string, pipe: boolean, copy: boolean,
  options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const original = Buffer.from(input);
  const volume = Volume.fromJSON({ "/in.raw": input, "/out.raw": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", source,
      "-video_size", "4x2", "-framerate", "4", "-i", pipe ? "pipe:0" : "/in.raw",
      ...(copy ? ["-c:v", "copy"] : ["-vf", "null"]), "-fps_mode", "passthrough",
      "-pix_fmt", target, "-f", "rawvideo", "/out.raw"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {
      if (pipe) for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
    })(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(input, original);
  assert.deepEqual(volume.readFileSync("/in.raw"), original);
  return { ...result, stderr, output: volume.readFileSync("/out.raw") as Buffer };
}

for (const source of frames) {
  for (const pipe of [false, true]) {
    for (const mode of ["copy", "null", "rgba"]) {
      it(`${source.format} ${pipe ? "13-byte stdin" : "file"} preserves three frames through ${mode}`, async () => {
        const result = await run(source.bytes, source.format, mode === "rgba" ? "rgba" : source.format, pipe, mode === "copy");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.output, mode === "rgba" ? rgba : source.bytes);
      });
    }
  }

  it(`encodes RGBA as ${source.format}`, async () => {
    const result = await run(rgba, "rgba", source.format, false, false);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, source.bytes);
  });

  for (const target of frames) {
    if (source === target) continue;
    it(`converts ${source.format} to ${target.format} without losing bitfields`, async () => {
      const result = await run(source.bytes, source.format, target.format, false, false);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, target.bytes);
    });
  }

  for (const copy of [false, true]) {
    it(`${source.format} ${copy ? "copy retains" : "decode omits"} a final short packet`, async () => {
      const input = Buffer.concat([source.bytes, source.bytes.subarray(0, 3)]);
      const result = await run(input, source.format, source.format, true, copy);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, copy ? input : source.bytes);
    });
  }

  for (const limits of [{ maxFrames: 2 }, { maxSamplesPerTrack: 2 }, { maxPixelsPerFrame: 7 },
    { maxMemoryBytes: 1 }, { maxOutputBytes: 47 }]) {
    it(`${source.format} retains resource limits ${JSON.stringify(limits)}`, async () => {
      const result = await run(source.bytes, source.format, source.format, false, false, { limits });
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
      assert.equal(result.output.toString(), "KEEP");
    });
  }
}
