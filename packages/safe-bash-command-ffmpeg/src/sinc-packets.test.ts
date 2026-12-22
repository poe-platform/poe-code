import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/sinc-packets.json" with { type: "json" };

async function run(source: string, args: string[] = ["-frames:a", "1"], options: FfmpegCommandsOptions = {}) {
  const volume = Volume.fromJSON({});
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-y", "-f", "lavfi", "-i", source, ...args, "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { result, stderr, output: volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : undefined };
}

// Exact mono PCM16 bytes recorded with FFmpeg 7.0.2, independently of waveform tests.
for (const { source, hex } of reference) {
  it(`emits exactly the first sinc packet for ${source}`, async () => {
    const actual = await run(source);
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.output, Buffer.from(hex, "hex"));
  });
}

it("preserves the sinc prefix across packet aliases and multiple output frames", async () => {
  const whole = Buffer.from(reference[2]!.hex, "hex");
  for (const source of reference.slice(0, 2).map(value => value.source)) {
    for (const [args, samples] of [[[], 64], [["-aframes", "1"], 13], [["-frames:a:0", "2"], 26]] as const) {
      const actual = await run(source, [...args]);
      assert.equal(actual.result.exitCode, 0, actual.stderr);
      assert.deepEqual(actual.output, whole.subarray(0, samples * 2));
    }
  }
});

it("stops sinc source allocation at the requested output packet", async () => {
  const actual = await run(reference[0]!.source, undefined, {
    limits: { maxSamplesPerTrack: 1, maxDurationSeconds: 13 / 8000 }
  });
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.deepEqual(actual.output, Buffer.from(reference[0]!.hex, "hex"));
});

it("retains later sinc packets when a downstream reverse filter needs them", async () => {
  const expected = Buffer.from(reference[2]!.hex, "hex");
  const actual = await run(reference[0]!.source, ["-af", "areverse", "-frames:a", "1"]);
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  // Reversal starts with the final, short source packet (64 modulo 13 samples).
  const reversed = Buffer.alloc(24);
  for (let i = 0; i < 12; i++) reversed.writeInt16LE(expected.readInt16LE(expected.length - 2 - i * 2), i * 2);
  assert.deepEqual(actual.output, reversed);
});

for (const limits of [{ maxMemoryBytes: 64 }, { maxSamplesPerTrack: 0 }, { maxDurationSeconds: 0.001 }]) {
  it(`rejects sinc packet generation over ${JSON.stringify(limits)}`, async () => {
    const actual = await run(reference[0]!.source, undefined, { limits });
    assert.notEqual(actual.result.exitCode, 0);
    assert.match(actual.stderr, /maxMemoryBytes|maxSamplesPerTrack|maxDurationSeconds/);
    assert.equal(actual.output, undefined);
  });
}

it("preserves CPU checkpoints for bounded sinc packets", async () => {
  await assert.rejects(run(reference[0]!.source, undefined, { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});
