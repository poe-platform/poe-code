import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(source: string, limits: NonNullable<FfmpegCommandsOptions["limits"]>) {
  const volume = Volume.fromJSON({});
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-f", "lavfi", "-i", source, "-t", "0.002", "-f", "f32le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { result, stderr, output: volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : undefined };
}

for (const maxFrames of [0, 1, 2, 4]) {
  for (const source of [
    "afirsrc=t=65:frequency=0 0.25 0.5 1:magnitude=1 1 0 0:phase=0 0 0 0:nb_samples=32:win_func=hann",
    "sinc=hp=500:hptaps=65:nb_samples=32"
  ]) {
    it(`keeps ${source.split("=")[0]} sample-rate aliases out of the ${maxFrames}-frame budget`, async () => {
      const limits = { maxFrames, maxMemoryBytes: 65536, maxSamplesPerTrack: 8, maxDurationSeconds: 0.1 };
      const fullName = await run(`${source}:sample_rate=8000`, limits);
      const alias = await run(`${source}:r=8000`, limits);
      assert.equal(fullName.result.exitCode, 0, fullName.stderr);
      assert.equal(alias.result.exitCode, 0, alias.stderr);
      assert.equal(alias.output!.length, 16 * 4);
      assert.deepEqual(alias.output, fullName.output);
    });
  }

  it(`rejects unavailable afireqsrc before consuming the ${maxFrames}-frame budget`, async () => {
    for (const rate of ["r", "sample_rate"]) {
      const actual = await run(`afireqsrc=taps=64:${rate}=8000:nb_samples=32`, { maxFrames });
      assert.notEqual(actual.result.exitCode, 0);
      assert.match(actual.stderr, /Unsupported lavfi source: afireqsrc/);
      assert.equal(actual.output, undefined);
    }
  });
}

it("rejects unavailable audio sources before allocating a video frame", async () => {
  const actual = await run("afireqsrc=r=8000", { maxMemoryBytes: 128 });
  assert.notEqual(actual.result.exitCode, 0);
  assert.match(actual.stderr, /Unsupported lavfi source: afireqsrc/);
  assert.equal(actual.output, undefined);
});
