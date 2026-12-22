import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import fixture from "./fixtures/aap-mu.json" with { type: "json" };
import deltaCases from "./fixtures/aap-delta.json" with { type: "json" };
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2, mono f64le at 8 kHz; both runs agreed byte for byte.
async function run(frames: number, options: string, limits = {}) {
  const volume = Volume.fromJSON({
    "/in": Buffer.from(fixture.inputHex.slice(0, frames * 16), "hex"),
    "/in1": Buffer.from(fixture.desiredHex.slice(0, frames * 16), "hex"),
    "/out": "keep"
  });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in",
      "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in1",
      "-filter_complex", `[0:a][1:a]aap=${options}[a]`, "-map", "[a]", "-t", "0.1",
      "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const { frames, mu, delta, expectedHex } of [
  ...fixture.cases.map(test => ({ ...test, delta: 0.5 })),
  ...deltaCases.map(test => ({ ...test, mu: 0.25 }))
]) {
  it(`aap matches all ${frames} recorded PCM16 samples with mu=${mu}, delta=${delta}`, async () => {
    const actual = await run(frames, `order=16:projection=2:mu=${mu}:delta=${delta}:out_mode=o:precision=double`);
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stderr, "");
    assert.equal(actual.output.toString("hex"), expectedHex);
  });
}

it("aap zero adaptation emits the desired signal", async () => {
  const actual = await run(64, "order=16:projection=3:mu=0:delta=0.5:precision=double");
  assert.equal(actual.exitCode, 0, actual.stderr);
  const desired = Buffer.from(fixture.desiredHex, "hex");
  assert.deepEqual(Array.from({ length: 64 }, (_, i) => actual.output.readInt16LE(i * 2)),
    Array.from({ length: 64 }, (_, i) => desired.readDoubleLE(i * 8) * 32768));
});

for (const option of ["order=0", "mu=-1", "mu=2", "projection=4", "delta=-1", "precision=3", "unknown=1"]) {
  it(`aap rejects ${option} without replacing output`, async () => {
    const actual = await run(64, option);
    assert.notEqual(actual.exitCode, 0);
    assert.match(actual.stderr, /aap/);
    assert.equal(actual.output.toString(), "keep");
  });
}

it("aap bounds history storage before replacing output", async () => {
  const actual = await run(64, "order=32767:precision=double", { maxMemoryBytes: 100000 });
  assert.notEqual(actual.exitCode, 0);
  assert.match(actual.stderr, /maxMemoryBytes/);
  assert.equal(actual.output.toString(), "keep");
});
