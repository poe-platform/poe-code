import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/scale-neighbor-yuv.json" with { type: "json" };

async function resize(input: Uint8Array, format: string, width: number, height: number,
  targetWidth: number, targetHeight: number, options: FfmpegCommandsOptions = {}, output: string[] = []) {
  const volume = Volume.fromJSON({ "/in.raw": Buffer.from(input), "/out.raw": "KEEP" });
  let stdout = "", stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw",
      "-vf", `scale=${targetWidth}:${targetHeight}:flags=neighbor`, "-fps_mode", "passthrough",
      ...output.length ? output : ["-pix_fmt", format, "-f", "rawvideo", "/out.raw"]],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in.raw"), Buffer.from(input));
  return { result, bytes: volume.readFileSync("/out.raw") as Buffer, stdout, stderr };
}

// Complete two-frame FFmpeg 5.1.4 WASM reproduction, with constant Y=22 U=52 V=228.
const uniform = Buffer.from("1616161616161616161616161616161634343434e4e4e4e41616161616161616161616161616161634343434e4e4e4e4", "hex");
for (const [width, height, expected] of [
  [2, 2, "1616161634e41616161634e4"],
  [8, 6, ("16".repeat(48) + "34".repeat(12) + "e4".repeat(12)).repeat(2)]
] as const) {
  it(`neighbor resize preserves saturated YUV420 planes at ${width}x${height}`, async () => {
    const { result, bytes, stderr } = await resize(uniform, "yuv420p", 4, 4, width, height);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(bytes.toString("hex"), expected);
  });
}

// Recorded FFmpeg 7.0.2 outputs: nonuniform planes, two distinct frames, odd/even geometry.
for (const source of references) {
  for (const target of source.outputs) {
    it(`neighbor ${source.format} ${source.width}x${source.height} → ${target.width}x${target.height} matches recorded bytes`, async () => {
      const { result, bytes, stderr } = await resize(Buffer.from(source.hex, "hex"), source.format,
        source.width, source.height, target.width, target.height);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(bytes.toString("hex"), target.hex);
    });
  }
}

for (const [format, sub, depth, alpha] of [
  ["yuv420p10le", 2, 10, false], ["yuv420p16le", 2, 16, false],
  ["yuv444p10le", 1, 10, false], ["yuv444p16le", 1, 16, false],
  ["yuva420p", 2, 8, true], ["yuva444p", 1, 8, true]
] as const) {
  const frames = Array.from({ length: 2 }, (_, frame) => Array.from({ length: alpha ? 4 : 3 }, (_, plane) => {
    const size = plane === 1 || plane === 2 ? 4 / sub : 4;
    return Array.from({ length: size * size }, (_, i) =>
      i === 0 ? 0 : i === 1 ? 2 ** depth - 1 : (frame * 257 + plane * 401 + i * 317) % 2 ** depth);
  }));
  const encode = (samples: number[]) => Buffer.from(samples.flatMap(value => depth === 8 ? [value] : [value & 255, value >> 8]));
  for (const [width, height, columns, rows] of [
    [2, 2, [1, 3], [1, 3]], [8, 6, [0, 0, 1, 1, 2, 2, 3, 3], [0, 1, 1, 2, 3, 3]]
  ] as const) {
    it(`neighbor preserves ${format} words and alpha at ${width}x${height}`, async () => {
      const expected = frames.flatMap(planes => planes.flatMap((samples, plane) => {
        const chroma = sub === 2 && (plane === 1 || plane === 2);
        const xs = chroma ? width === 2 ? [1] : [0, 0, 1, 1] : columns;
        const ys = chroma ? height === 2 ? [1] : [0, 1, 1] : rows;
        return ys.flatMap(y => xs.map(x => samples[y * (chroma ? 2 : 4) + x]!));
      }));
      const { result, bytes, stderr } = await resize(encode(frames.flat(2)), format, 4, 4, width, height);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(bytes, encode(expected));
    });
  }
}

it("neighbor resize preserves two-frame PTS, duration, rate, and negotiated format", async () => {
  const { result, stdout, stderr } = await resize(uniform, "yuv420p", 4, 4, 2, 2, {}, ["-bitexact", "-f", "framecrc", "-"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.match(stdout, /#tb 0: 1\/4\n/);
  assert.match(stdout, /#dimensions 0: 2x2\n/);
  const packets = stdout.split("\n").filter(line => line.startsWith("0,"));
  assert.deepEqual(packets.map(line => line.split(",").slice(0, 5).map(Number)), [[0, 0, 0, 1, 6], [0, 1, 1, 1, 6]]);
});

for (const limits of [{ maxPixelsPerFrame: 47 }, { maxOutputBytes: 143 }, { maxMemoryBytes: 1 }]) {
  it(`neighbor enlargement respects ${Object.keys(limits)[0]} and preserves destination`, async () => {
    const { result, bytes, stderr } = await resize(uniform, "yuv420p", 4, 4, 8, 6, { limits });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.match(stderr, new RegExp(Object.keys(limits)[0]!));
    assert.equal(bytes.toString(), "KEEP");
  });
}
