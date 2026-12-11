import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { it } from "node:test";
import { Volume } from "memfs";
import { allMediaAsts, serializeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";

function assertResampledPcm16(actual: Buffer, expected: Buffer) {
  // 8200 stereo frames at 8 kHz become 4100 stereo frames at 4 kHz.
  assert.equal(actual.length, 4100 * 2 * 2);
  assert.equal(expected.length, 4100 * 2 * 2);
  // Native resampling kernels can round differently across CPUs and FFmpeg versions.
  // Keep interleaved channel order exact and allow only one signed PCM16 level per sample.
  for (let offset = 0; offset < actual.length; offset += 2) {
    const value = actual.readInt16LE(offset);
    const reference = expected.readInt16LE(offset);
    assert.ok(Math.abs(value - reference) <= 1,
      `frame ${Math.floor(offset / 4)}, channel ${offset / 2 % 2}: ${value} vs ${reference}`);
  }
}

it("accepts one PCM16 rounding level in either direction for resampled ALAC", () => {
  const expected = Buffer.alloc(4100 * 2 * 2);
  for (const [i, value] of [-32767, -256, -1, 0, 255, 32766].entries()) {
    expected.writeInt16LE(value, i * 2);
  }
  for (const delta of [-1, 1]) {
    const actual = Buffer.from(expected);
    for (let offset = 0; offset < actual.length; offset += 2) {
      actual.writeInt16LE(expected.readInt16LE(offset) + delta, offset);
    }
    assertResampledPcm16(actual, expected);
  }
});

it("rejects resampled ALAC sample errors larger than one PCM16 level", () => {
  const expected = Buffer.alloc(4100 * 2 * 2);
  for (const offset of [0, 2, expected.length - 2]) for (const delta of [-2, 2]) {
    const actual = Buffer.from(expected);
    actual.writeInt16LE(delta, offset);
    assert.throws(() => assertResampledPcm16(actual, expected), assert.AssertionError);
  }
});

it("rejects missing or extra resampled ALAC frames even when both outputs agree", () => {
  const expected = Buffer.alloc(4100 * 2 * 2);
  for (const length of [expected.length - 4, expected.length + 4]) {
    const actual = Buffer.alloc(length);
    assert.throws(() => assertResampledPcm16(actual, expected), assert.AssertionError);
    assert.throws(() => assertResampledPcm16(expected, actual), assert.AssertionError);
    assert.throws(() => assertResampledPcm16(actual, actual), assert.AssertionError);
  }
});

for (const flags of [[], ["-ar", "4000"], ["-ac", "1"]]) {
  it(`narrows decoded ALAC like native FFmpeg with ${flags.join(" ") || "no processing"}`, async () => {
    const pcm = Buffer.alloc(8200 * 2 * 3);
    for (let i = 0; i < 8200 * 2; i++) pcm.writeIntLE((i * 19937) % 16777216 - 8388608, i * 3, 3);
    const raw = allMediaAsts().find(plugin => plugin.id === "s24le")!;
    const input = serializeMp4(raw.parse(pcm, { sampleRate: 8000, channels: 2 }), { audioCodec: "alac" });
    const native = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0", ...flags, "-f", "s16le", "pipe:1"], { input });
    assert.equal(native.status, 0, native.stderr.toString());
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/input.m4a", input);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-i", "/input.m4a", ...flags, "-f", "s16le", "/output"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/output") as Buffer;
    if (flags.includes("-ar")) assertResampledPcm16(output, native.stdout);
    else assert.deepEqual(output, native.stdout);
  });
}
