import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const input = Buffer.from(encodeWav({ sampleRate: 8000, channels: [
  Float64Array.from([-32768, -16384, -256, 0, 256, 16384, 32512, 32767], value => value / 32768)
] }));

async function run(args: string[], options: FfmpegCommandsOptions = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.wav": Buffer.from(input), "/out.wav": "KEEP" });
  const reads: string[] = [];
  const writes: string[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-y", "-i", "/in.wav", ...args, "/out.wav"], cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, {
    read(path, bytes) { reads.push(path); return bytes; },
    create(path) { writes.push(path); }
  }));
  return { ...result, stderr, reads, writes, output: volume.readFileSync("/out.wav") as Buffer };
}

for (const codecs of [
  ["-c:a", "copy"], ["-c:a:0", "copy"], ["-codec:a:0", "copy"], ["-c:a:00", "copy"],
  ["-c:a", "unknown", "-c:a:0", "copy"],
  ["-c:a:0", "unknown", "-codec:a", "copy"],
  ["-c:a:0", "unknown", "-acodec", "copy"],
  ["-c:a:0", "unknown", "-c", "copy"],
  ["-c:a:0", "pcm_u8", "-codec", "copy"],
  ["-c:a:0", "pcm_u8", "-codec:a:0", "copy", "-c:a:1", "unknown"]
]) {
  it(`copies exact PCM with ${codecs.join(" ")}`, async () => {
    const result = await run(codecs, { features: { audioTranscode: false } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.reads.includes("/in.wav"));
    assert.ok(result.writes.includes("/out.wav"));
    assert.deepEqual(parseWav(result.output).tracks[0]!.samples.map(sample => sample.data),
      parseWav(input).tracks[0]!.samples.map(sample => sample.data));
  });
}

for (const codecs of [["-c:a:0", "pcm_u8"], ["-codec:a:0", "pcm_u8"], ["-c:a", "copy", "-c:a:0", "pcm_u8"]]) {
  it(`selects the indexed WAV encoder with ${codecs.join(" ")}`, async () => {
    const result = await run(codecs);
    assert.equal(result.exitCode, 0, result.stderr);
    const track = parseWav(result.output).tracks[0]!;
    assert.equal(track.codecDescriptions[0]!.codecName, "pcm_u8");
    assert.deepEqual(Buffer.concat(track.samples.map(sample => Buffer.from(sample.data))),
      Buffer.from([0, 64, 127, 128, 129, 192, 255, 255]));
  });
}

it("ignores a nonmatching audio ordinal", async () => {
  const result = await run(["-c:a:1", "pcm_u8"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(parseWav(result.output).tracks[0]!.samples.map(sample => sample.data),
    parseWav(input).tracks[0]!.samples.map(sample => sample.data));
});

for (const option of ["-c:a:", "-c:a:-1", "-c:a:1.5", "-c:a:foo:0", "-codec:a:0x0", "-codec:a:1e0", "-codec:a:9007199254740992"]) {
  it(`rejects malformed ${option} before media access`, async () => {
    const result = await run([option, "copy"]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("Invalid audio codec option"), result.stderr);
    assert.deepEqual(result.reads, []);
    assert.deepEqual(result.writes, []);
    assert.equal(result.output.toString(), "KEEP");
  });
}

for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxMemoryBytes: 1 }]) {
  it(`retains ${Object.keys(limits)[0]} for indexed audio copy`, async () => {
    const result = await run(["-c:a:0", "copy"], { limits });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), result.stderr);
    assert.deepEqual(result.writes, []);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("retains cancellation for indexed audio copy", async () => {
  const reason = new Error("cancel indexed audio");
  await assert.rejects(run(["-c:a:0", "copy"], {}, AbortSignal.abort(reason)), error => error === reason);
});

it("rejects filtering an indexed audio stream copy", async () => {
  const result = await run(["-c:a:0", "copy", "-af", "volume=0"]);
  assert.equal(result.exitCode, 218, result.stderr);
  assert.ok(result.stderr.includes("Filtering and streamcopy cannot be used together"), result.stderr);
  assert.deepEqual(result.writes, []);
  assert.equal(result.output.toString(), "KEEP");
});

it("rejects multiple indexed container audio outputs before writing", async () => {
  const result = await run(["-map", "0:a", "-map", "0:a", "-c:a:0", "copy"]);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes("Indexed audio codecs require a single audio output stream outside checksum output"), result.stderr);
  assert.deepEqual(result.writes, []);
  assert.equal(result.output.toString(), "KEEP");
});

for (const limits of [{ maxFrames: 0 }, { maxSamplesPerTrack: 0 }]) {
  it(`preserves the copy control behavior for ${Object.keys(limits)[0]}`, async () => {
    const control = await run(["-c:a", "copy"], { limits });
    const indexed = await run(["-c:a:0", "copy"], { limits });
    assert.equal(indexed.exitCode, control.exitCode, indexed.stderr);
    assert.equal(indexed.stderr, control.stderr);
    assert.deepEqual(indexed.output, control.output);
    assert.deepEqual(indexed.writes, control.writes);
  });
}

it("retains sample accounting for indexed audio encoding and filtering", async () => {
  const result = await run(["-c:a:0", "pcm_u8", "-af", "loudnorm"], { limits: { maxSamplesPerTrack: 1 } });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes("maxSamplesPerTrack"), result.stderr);
  assert.deepEqual(result.writes, []);
  assert.equal(result.output.toString(), "KEEP");
});
