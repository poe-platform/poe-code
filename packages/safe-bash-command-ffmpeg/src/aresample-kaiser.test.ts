import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 stereo f64le, 2048 frames at 8 kHz -> 11025 Hz.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/aresample-kaiser.json.gz", import.meta.url))).toString()) as {
  inputHex: string; cases: { args: string[]; outputHex: string }[];
};

async function convert(args: string[]) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

function filteredArgs(filter: string, options: string[] = []) {
  return ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
    "-af", filter, ...options, "-f", "f64le", "/out"];
}

for (const recording of fixture.cases) {
  it(`matches recorded ${recording.args[recording.args.indexOf("-af") + 1]}`, async () => {
    const result = await convert(recording.args);
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = Buffer.from(recording.outputHex, "hex");
    assert.equal(result.output.length, expected.length);
    for (let offset = 0; offset < expected.length; offset += 8) {
      assert.ok(Math.abs(result.output.readDoubleLE(offset) - expected.readDoubleLE(offset)) < 1e-12,
        `sample ${offset / 8}: ${result.output.readDoubleLE(offset)} != ${expected.readDoubleLE(offset)}`);
    }
  });
}

it("applies Kaiser beta through a complex filter graph", async () => {
  const expected = await convert(filteredArgs("aresample=11025:kaiser_beta=4"));
  const args = [...fixture.cases[1]!.args];
  const index = args.indexOf("-af");
  args.splice(index, 2, "-filter_complex", "[0:a]aresample=11025:kaiser_beta=4[out]", "-map", "[out]");
  const result = await convert(args);
  assert.equal(expected.exitCode, 0, expected.stderr);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.output.equals(expected.output), "PCM output differs");
});

for (const beta of [2, 2.5, 16]) {
  it(`negotiates the output rate with Kaiser beta ${beta} alone`, async () => {
    const expected = await convert(filteredArgs(`aresample=11025:kaiser_beta=${beta}`));
    const result = await convert(filteredArgs(`aresample=kaiser_beta=${beta}`, ["-ar", "11025"]));
    assert.equal(expected.exitCode, 0, expected.stderr);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.output.equals(expected.output), "PCM output differs");
  });
}

for (const [filter, options] of [
  ["aresample=11025:kaiser_beta=4:kaiser_beta=9:", []],
  ["aresample=8000:kaiser_beta=4,aresample=11025", []],
  ["aresample=11025", ["-kaiser_beta", "4"]],
  ["aresample=8000:kaiser_beta=4", ["-ar", "11025"]]
] as const) {
  it(`keeps Kaiser beta local and honors the last value: ${filter} ${options.join(" ")}`, async () => {
    const expected = await convert(options.some(option => option === "-ar")
      ? filteredArgs("anull", ["-ar", "11025"]) : fixture.cases[0]!.args);
    const result = await convert(filteredArgs(filter, [...options]));
    assert.equal(expected.exitCode, 0, expected.stderr);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.output.equals(expected.output), "PCM output differs");
  });
}

for (const value of ["", " ", "1.9", "16.1", "NaN", "Infinity", "4=9"]) {
  it(`rejects invalid Kaiser beta '${value}' before replacing output`, async () => {
    const result = await convert(filteredArgs(`aresample=11025:kaiser_beta=${value}`));
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.output.toString(), "KEEP");
    assert.ok(result.stderr.includes("kaiser_beta must be"), result.stderr);
  });
}
