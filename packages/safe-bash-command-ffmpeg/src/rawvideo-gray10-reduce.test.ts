import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function reduce(input: Buffer, size: number) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray10le", "-video_size", `${size}x${size}`,
      "-framerate", "10", "-i", "/in", "-vf", "null", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  return volume.readFileSync("/out") as Buffer;
}

// FFmpeg 7.0.2 recordings: two 4x4 gray10le frames at 10 fps.
for (const [name, input, expected] of [
  ["uniform", "ff01".repeat(16) + "ff03".repeat(16),
    "7f807f80807f807f7f807f80807f807fffffffffffffffffffffffffffffffff"],
  ["ramp", "0000140029003d00520067007b009000a400b900ce00e200f7000b01200135010b002000340049005d00720087009b00b000c400d900ee00020117012b014001",
    "00050a0f15191f24292e33393e42484d03080d12181c22262c31363c41454b4f"]
] as const) {
  it(`reduces ${name} gray10le samples to gray with spatial rounding across both frames`, async () => {
    assert.equal((await reduce(Buffer.from(input, "hex"), 4)).toString("hex"), expected);
  });
}

// Recorded from upstream FFmpeg WASM 0.0.77, also checked against the native recordings above.
for (const [size, pattern, expected] of [
  [4, "edge", "ff7d37c1b62feb289429249f3d3c2b2fb45664e55d8e748ea2c67ce4d759d6f5"],
  [8, "edge", "43d8f5a2980e80fe08cde139625ec24f8ff95a4b1166a19dbfde789240ac9e2f"],
  [8, "uniform", "2937268217819a6ed2900c895b8a4e69d3278fe7afa95c9efdc9c14cff5ea8f4"],
  [8, "ramp", "26ac9d205c325e43942c7b32ed991d56f4b67a0d18bad0d969a373ab2175c19d"],
  [16, "edge", "5e4c66c03fcc9a6c007c6adf408c999a1a22a8d0d6c5c1cf9d4046e305ca5445"],
  [16, "uniform", "521d539218c0f81b412e390bbf1c4d662109403e9a88aed544a93aa5f042dae2"],
  [16, "ramp", "ba6a178fd7455bf8dece728e3a8f94b2299c5f291c967ca47847cd97dbcfc705"]
] as const) {
  it(`reduces two ${size}x${size} gray10le ${pattern} frames without losing low bits`, async () => {
    const input = Buffer.alloc(size * size * 4);
    for (let frame = 0; frame < 2; frame++) for (let pixel = 0; pixel < size * size; pixel++) {
      const sample = pattern === "uniform" ? frame === 0 ? 511 : 1023
        : pattern === "ramp" ? Math.floor(((pixel * 1319 + frame * 731) % 65536) / 64)
        : [0, 1, 2, 3, 255, 256, 257, 258, 509, 510, 511, 512, 1020, 1021, 1022, 1023][(pixel + frame) % 16]!;
      input.writeUInt16LE(sample, (frame * size * size + pixel) * 2);
    }
    const output = await reduce(input, size);
    assert.equal(output.length, size * size * 2);
    assert.equal(createHash("sha256").update(output).digest("hex"), expected);
  });
}
