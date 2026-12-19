import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Three 4x2 frames with distinct channels, frame contents and alpha values.
const pixels = Array.from({ length: 24 }, (_, i) => [
  (37 + i * 29) % 256, (61 + i * 43) % 256, (93 + i * 71) % 256, (17 + i * 53) % 256
]);
const bgr = Buffer.from(pixels.flatMap(([r, g, b]) => [b!, g!, r!]));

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

for (const [format, input, rgba] of [
  ["bgr24", bgr, Buffer.from(pixels.flatMap(([r, g, b]) => [r!, g!, b!, 255]))],
  ["rgb24", Buffer.from(pixels.flatMap(([r, g, b]) => [r!, g!, b!])),
    Buffer.from(pixels.flatMap(([r, g, b]) => [r!, g!, b!, 255]))],
  ["bgra", Buffer.from(pixels.flatMap(([r, g, b, a]) => [b!, g!, r!, a!])), Buffer.from(pixels.flat())],
  ["rgba", Buffer.from(pixels.flat()), Buffer.from(pixels.flat())]
] as const) {
  for (const pipe of [false, true]) {
    for (const mode of ["copy", "null", "rgba"]) {
      it(`${format} ${pipe ? "13-byte stdin" : "file"} preserves three frames through ${mode}`, async () => {
        const result = await run(input, format, mode === "rgba" ? "rgba" : format, pipe, mode === "copy");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.output, mode === "rgba" ? rgba : input);
      });
    }
  }
}

for (const copy of [false, true]) {
  it(`BGR24 ${copy ? "copy retains" : "decode omits"} a final short packet`, async () => {
    const input = Buffer.concat([bgr, bgr.subarray(0, 5)]);
    const result = await run(input, "bgr24", "bgr24", true, copy);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, copy ? input : bgr);
  });
}

for (const limits of [{ maxFrames: 2 }, { maxSamplesPerTrack: 2 }, { maxPixelsPerFrame: 7 },
  { maxMemoryBytes: 1 }, { maxOutputBytes: 71 }]) {
  it(`BGR24 retains resource limits ${JSON.stringify(limits)}`, async () => {
    const result = await run(bgr, "bgr24", "bgr24", false, false, { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!));
    assert.equal(result.output.toString(), "KEEP");
  });
}
