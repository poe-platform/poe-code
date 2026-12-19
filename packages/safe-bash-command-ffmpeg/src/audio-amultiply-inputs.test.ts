import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(graph: string, pipe = false, inputs = 2, simple = false) {
  const volume = Volume.fromJSON({ "/out": "keep" });
  const waves = [
    [8192, -16384, 4096, -8192],
    [-16384, 8192, 16384, -4096],
    [4096, 4096, -8192, 16384]
  ].map(samples => encodeWav({ sampleRate: 8000,
    channels: [Float64Array.from(samples, sample => sample / 32768)] }));
  for (let index = 0; index < inputs; index++) volume.writeFileSync(`/${index}.wav`, waves[index]!);
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", ...Array.from({ length: inputs }, (_, index) =>
      ["-i", pipe && index === 0 ? "pipe:0" : `/${index}.wav`]).flat(),
    simple ? "-af" : "-filter_complex", graph, "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () { if (pipe) yield waves[0]!; })(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") };
}

for (const pipe of [false, true]) {
  it(`amultiply fills omitted input labels with unused audio streams (stdin=${pipe})`, async () => {
    const explicit = await run("[0:a][1:a]amultiply", pipe);
    assert.equal(explicit.exitCode, 0, explicit.stderr);
    assert.deepEqual(explicit.output, Buffer.from("00f000f000080004", "hex"));
    for (const prefix of ["", "[0:a]", "[1:a]", "[1:0]"]) {
      const result = await run(`${prefix}amultiply`, pipe);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, explicit.output);
    }
  });
}

it("named amultiply preserves explicit stream choices and skips consumed streams", async () => {
  const explicit = await run("[2:a][1:a]amultiply@mul", false, 3);
  const partial = await run("[0:a]anullsink;[2:a]amultiply@mul", false, 3);
  assert.equal(explicit.exitCode, 0, explicit.stderr);
  assert.equal(partial.exitCode, 0, partial.stderr);
  assert.deepEqual(partial.output, explicit.output);
  const repeated = await run("[1:a][1:a]amultiply");
  assert.equal(repeated.exitCode, 0, repeated.stderr);
  assert.deepEqual(repeated.output, Buffer.from("0020000800200002", "hex"));
});

for (const graph of ["amultiply", "[0:a]amultiply", "[0:a]anullsink;amultiply"]) {
  it(`rejects exhausted audio inputs without replacing output: ${graph}`, async () => {
    const result = await run(graph, false, 1);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stderr.includes("No available stream"), result.stderr);
    assert.equal(result.output.toString(), "keep");
  });
}

it("requires a complex graph for amultiply's two inputs", async () => {
  const result = await run("amultiply", false, 2, true);
  assert.notEqual(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString(), "keep");
});
