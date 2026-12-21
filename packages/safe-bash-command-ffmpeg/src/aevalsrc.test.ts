import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/aevalsrc.json" with { type: "json" };

async function run(args: string[], options: FfmpegCommandsOptions = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({});
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { result, stderr, output: volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : undefined };
}

// Recorded FFmpeg 7.0.2 PCM, including exact fade boundaries and stereo order.
for (const { args, hex } of reference) {
  it(`generates audio from ${args.slice(5, -3).join(" ")}`, async () => {
    const { result, stderr, output } = await run(args);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(hex, "hex"));
  });
}

for (const source of [
  "aevalsrc=exprs=0.25|-0.25:sample_rate=8000:n=32:d=0.016:c=stereo",
  "aevalsrc=0.25|-0.25:32:8000:0.016:stereo",
  "aevalsrc=0.25|-0.25:s=8000:n=37:d=0.016"
]) {
  it(`accepts source options ${source}`, async () => {
    const { result, stderr, output } = await run(["-v", "error", "-f", "lavfi", "-i", source, "-f", "s16le", "/out"]);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(reference[5]!.hex, "hex"));
  });
}

it("keeps sample number and time continuous across packets", async () => {
  const { result, stderr, output } = await run(["-v", "error", "-f", "lavfi", "-i",
    "aevalsrc=n/s|t:s=8000:n=3:d=0.002:c=stereo", "-f", "f64le", "/out"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(output!.length, 16 * 2 * 8);
  for (let i = 0; i < 16; i++) {
    assert.equal(output!.readDoubleLE(i * 16), i / 8000);
    assert.equal(output!.readDoubleLE(i * 16 + 8), i / 8000);
  }
});

for (const limits of [{ maxMemoryBytes: 1024 }, { maxSamplesPerTrack: 1 }, { maxDurationSeconds: 0.001 }]) {
  it(`enforces source limits ${JSON.stringify(limits)}`, async () => {
    const { result, stderr, output } = await run(["-f", "lavfi", "-i", "aevalsrc=0.25:s=8000:n=32:d=0.016", "-f", "s16le", "/out"], { limits });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /maxMemoryBytes|maxSamplesPerTrack|maxDurationSeconds/);
    assert.equal(output, undefined);
  });
}

it("cancels generation within a large requested packet", async () => {
  const controller = new AbortController();
  const pending = run(["-f", "lavfi", "-i", "aevalsrc=sin(2*PI*440*t):s=48000:n=2147483647:d=10", "-f", "s16le", "/out"], {}, controller.signal);
  setImmediate(() => controller.abort(new Error("cancel aevalsrc")));
  await assert.rejects(pending, /cancel aevalsrc/);
});

for (const options of ["s=0", "n=0", "d=-2", "c=missing", "c=stereo", "missing=1"]) {
  it(`rejects invalid source options ${options}`, async () => {
    const { result, output } = await run(["-f", "lavfi", "-i", `aevalsrc=0.25:${options}`, "-f", "s16le", "/out"]);
    assert.notEqual(result.exitCode, 0);
    assert.equal(output, undefined);
  });
}
