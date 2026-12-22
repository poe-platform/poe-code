import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { y4mAst, type MediaDocument } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";
import recording from "./fixtures/fpsmax.json" with { type: "json" };

const pixels = Buffer.from(recording.inputBase64, "base64");
const input = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "16x16", "-framerate", "5", "-i", "/in"];
const output = ["-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"];

async function run(options: string[], settings: FfmpegCommandsOptions = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": pixels, "/out": "KEEP" });
  let stderr = "", reads = 0, writes = 0;
  const result = await executeWithVolume(createFfmpegCommand(settings), {
    command: "ffmpeg", args: ["-y", "-v", "error", ...input, ...options, ...output],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, fs => observeFiles(fs, {
    read(_path, bytes) { reads++; return bytes; }, create() { writes++; }
  }));
  return { ...result, stderr, reads, writes, volume, output: volume.readFileSync("/out") };
}

for (const { option, rate, indices } of recording.cases) {
  it(`matches recorded ${option} ${rate} output bytes`, async () => {
    const result = await run([option, rate]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.concat(indices.map(index => pixels.subarray(index * 256, (index + 1) * 256))));
  });
}

for (const selector of ["v:1", "V:1", "1", "a", "v:12"]) {
  it(`leaves unmatched fpsmax:${selector} unchanged`, async () => {
    const result = await run([`-fpsmax:${selector}`, "2"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, pixels);
  });
}

for (const options of [
  ["-fpsmax", "10", "-fpsmax:v:0", "4/2"],
  ["-fpsmax:V:0", "10", "-fpsmax", "2"],
  ["-fpsmax:0", "2", "-fpsmax:v:1", "10"]
]) {
  it(`uses the last matching ceiling: ${options.join(" ")}`, async () => {
    const result = await run(options);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.concat([0, 1, 2, 4, 7, 9].map(index => pixels.subarray(index * 256, (index + 1) * 256))));
  });
}

for (const [option, rate] of [
  ["-fpsmax", "0"], ["-fpsmax", "-2"], ["-fpsmax", "NaN"], ["-fpsmax", "1/0"],
  ["-fpsmax:", "2"], ["-fpsmax:v:-1", "2"], ["-fpsmax:v:foo", "2"], ["-fpsmax:v:0:1", "2"]
]) {
  it(`rejects ${option} ${rate} before reading media`, async () => {
    const result = await run([option!, rate!]);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.reads, 0);
    assert.equal(result.writes, 0);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("rejects a forced rate or non-CFR mode only for a matching ceiling", async () => {
  for (const options of [["-r", "2"], ["-fps_mode", "passthrough"]]) {
    const matched = await run([...options, "-fpsmax:v:0", "2"]);
    assert.equal(matched.exitCode, 234, matched.stderr);
    assert.equal(matched.writes, 0);
    const unmatched = await run([...options, "-fpsmax:v:1", "2"]);
    assert.equal(unmatched.exitCode, 0, unmatched.stderr);
  }
});

it("caps the filtered rate without increasing it or replacing fps filtering", async () => {
  const baseline = await run(["-vf", "fps=1"]);
  const capped = await run(["-vf", "fps=1", "-fpsmax", "2"]);
  assert.equal(baseline.exitCode, 0, baseline.stderr);
  assert.equal(capped.exitCode, 0, capped.stderr);
  assert.equal(baseline.output.length, 2 * 256);
  assert.deepEqual(capped.output, baseline.output);
});

it("applies the output frame limit after rate synchronization", async () => {
  const result = await run(["-fpsmax", "2", "-frames:v", "5"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.concat([0, 1, 2, 4, 7].map(index => pixels.subarray(index * 256, (index + 1) * 256))));
});

it("resets ceilings between output files", async () => {
  const result = await run(["-fpsmax", "2", ...output.slice(0, -1), "/first"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/first").length, 6 * 256);
  assert.deepEqual(result.output, pixels);
});

it("selects rates independently for mapped video streams", async () => {
  const plugin = y4mAst();
  let document: MediaDocument | undefined;
  const volume = Volume.fromJSON({ "/in": pixels });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ asts: [{ ...plugin, serialize(doc, options) {
    document = doc;
    return plugin.serialize(doc, options);
  } }] }), {
    command: "ffmpeg", args: [...input, "-map", "0:v", "-map", "0:v", "-fpsmax:v:1", "2", "/out.y4m"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(document?.tracks.map(track => track.decodedVideoFrames?.map(frame => frame.ptsSeconds)),
    [Array.from({ length: 10 }, (_, index) => index / 5), [0, 0.5, 1, 1.5, 2, 2.5]]);
  assert.deepEqual(document?.tracks.map(track => track.decodedVideoFrames?.[0]?.durationSeconds), [0.2, 0.5]);
});

for (const limits of [{ maxMemoryBytes: 1 }, { maxMemoryBytes: 13000 }, { maxOutputBytes: 1000 },
  { maxFrames: 2 }, { maxSamplesPerTrack: 5 }]) {
  it(`bounds fpsmax with ${JSON.stringify(limits)}`, async () => {
    const result = await run(["-fpsmax:v:0", "2"], { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.writes, 0);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("enforces the CPU budget", async () => {
  await assert.rejects(run(["-fpsmax", "2"], { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});

it("fits the recorded conversion into one MiB", async () => {
  const result = await run(["-fpsmax", "2"], { limits: { maxMemoryBytes: 1024 * 1024 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.length, 1536);
});

it("honors cancellation", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancel fpsmax"));
  await assert.rejects(run(["-fpsmax", "2"], {}, controller.signal), /cancel fpsmax/);
});
