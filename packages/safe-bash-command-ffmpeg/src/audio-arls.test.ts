import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import fixture from "./fixtures/arls-lambda.json" with { type: "json" };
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
      "-filter_complex", `[0:a][1:a]arls=${options}[a]`, "-map", "[a]", "-t", "0.1",
      "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const { frames, lambda, expectedHex } of fixture.cases) {
  it(`arls matches all ${frames} recorded PCM16 samples with lambda=${lambda}`, async () => {
    const actual = await run(frames, `order=16:lambda=${lambda}:delta=0.5:out_mode=o:precision=double`);
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stderr, "");
    assert.equal(actual.output.toString("hex"), expectedHex);
  });
}

for (const option of ["order=0", "lambda=-1", "lambda=2", "delta=-1", "precision=3", "unknown=1"]) {
  it(`arls rejects ${option} without replacing output`, async () => {
    const actual = await run(64, option);
    assert.notEqual(actual.exitCode, 0);
    assert.match(actual.stderr, /arls/);
    assert.equal(actual.output.toString(), "keep");
  });
}

it("arls bounds history storage before replacing output", async () => {
  const actual = await run(64, "order=32767:precision=double", { maxMemoryBytes: 100000 });
  assert.notEqual(actual.exitCode, 0);
  assert.match(actual.stderr, /maxMemoryBytes/);
  assert.equal(actual.output.toString(), "keep");
});

for (const [mode, source] of [["i", "inputHex"], ["d", "desiredHex"], ["o", "desiredHex"], ["n", "inputHex"], ["e", undefined]] as const) {
  it(`arls routes ${mode} with zero initial covariance`, async () => {
    const actual = await run(64, `order=16:delta=0:out_mode=${mode}:precision=double`);
    assert.equal(actual.exitCode, 0, actual.stderr);
    const expected = Buffer.alloc(128);
    if (source) {
      const input = Buffer.from(fixture[source], "hex");
      for (let i = 0; i < 64; i++) expected.writeInt16LE(input.readDoubleLE(i * 8) * 32768, i * 2);
    }
    assert.deepEqual(actual.output, expected);
  });
}

it("arls accepts positional options before downstream filters", async () => {
  const actual = await run(64, "16:0.9375:0.5:o:double,volume=0");
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.deepEqual(actual.output, Buffer.alloc(128));
});
