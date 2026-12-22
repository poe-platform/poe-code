import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/anoisesrc-packets.json" with { type: "json" };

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

// Recorded FFmpeg 7.0.2 PCM16 bytes, 8000 Hz mono, seed 42.
for (const option of ["n", "nb_samples", "control"] as const) {
  it(`emits exactly the recorded first noise packet for ${option}`, async () => {
    const source = `anoisesrc=d=0.032:r=8000:seed=42${option === "control" ? "" : `:${option}=13`}`;
    const { result, stderr, output } = await run(source);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(reference[option], "hex"));
    if (option !== "control") {
      const unrestricted = await run(source, []);
      assert.equal(unrestricted.result.exitCode, 0, unrestricted.stderr);
      assert.equal(unrestricted.output!.length, 512);
      assert.deepEqual(output, unrestricted.output!.subarray(0, 26));
    }
  });
}

for (const args of [["-frames:a", "1"], ["-aframes", "1"], ["-frames:a:0", "1"], ["-frames:0", "1"], ["-frames", "1"]]) {
  it(`stops noise generation at ${args[0]} before charging later packets`, async () => {
    const { result, stderr, output } = await run("anoisesrc=d=3600:r=8000:n=13:seed=42", args, {
      limits: { maxMemoryBytes: 4096, maxSamplesPerTrack: 1, maxDurationSeconds: 1 }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(reference.n, "hex"));
  });
}

it("keeps later noise samples when a downstream filter reverses the source", async () => {
  const { result, stderr, output } = await run("anoisesrc=d=0.032:r=8000:n=13:seed=42", ["-af", "areverse", "-frames:a", "1"]);
  assert.equal(result.exitCode, 0, stderr);
  const expected = Buffer.from(reference.control, "hex");
  // Reversing the source emits its final, nine-sample packet first.
  const reversed = Buffer.alloc(18);
  for (let i = 0; i < 9; i++) reversed.writeInt16LE(expected.readInt16LE(expected.length - (i + 1) * 2), i * 2);
  assert.deepEqual(output, reversed);
});

for (const frames of [0, 2]) {
  it(`emits ${frames} requested noise packets without padding`, async () => {
    const { result, stderr, output } = await run("anoisesrc=d=0.032:r=8000:n=13:seed=42", ["-frames:a", String(frames)]);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(reference.control, "hex").subarray(0, frames * 26));
  });
}

it("retains later source packets for an audio trim filter", async () => {
  const { result, stderr, output } = await run("anoisesrc=d=0.032:r=8000:n=13:seed=42", ["-af", "atrim=start_sample=13", "-frames:a", "1"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.from(reference.control, "hex").subarray(26, 52));
});

for (const [limits, message] of [
  [{ maxMemoryBytes: 64 }, "maxMemoryBytes"],
  [{ maxSamplesPerTrack: 0 }, "maxSamplesPerTrack"]
] as const) {
  it(`still checks ${message} for a requested noise packet`, async () => {
    const { result, stderr, output } = await run("anoisesrc=d=3600:r=8000:n=13:seed=42", undefined, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(message), stderr);
    assert.equal(output, undefined);
  });
}
