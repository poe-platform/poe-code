import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const samples = Float64Array.from([0, 1, -1, 2, -2, 3, -3, 4], value => value / 32768);
const wav = encodeWav({ sampleRate: 8000, channels: [samples] });

async function run(args: string[], options: FfmpegCommandsOptions = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.wav": Buffer.from(wav), "/out.wav": "KEEP" });
  const reads: string[] = [];
  const writes: string[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal,
    stdin: (async function* () { yield assert.fail("unexpected stdin read"); })(),
    stdout: { async write() { assert.fail("unexpected stdout write"); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, {
    read(path, bytes) { reads.push(path); return bytes; },
    create(path) { writes.push(path); }
  }));
  return { ...result, stderr, reads, writes, volume };
}

// FFmpeg n7.0.2 fftools/opt_common.c opt_loglevel consumes a complete decimal
// integer or a named level after optional logging flags.
for (const level of [
  "banana", "1.5", "1.0", "1e1", "0x10", "NaN", "Infinity", "16 ",
  "toString", "constructor", "level+banana", "repeat+level+1.5", "level+info+repeat"
]) {
  it(`rejects invalid loglevel ${level} before input and output access`, async () => {
    const args = ["-loglevel", level, "-y", "-i", "/in.wav", "/out.wav"];
    const syncReads: string[] = [];
    const syncWrites: string[] = [];
    assert.equal(evalSyncFfmpeg(args, undefined,
      path => { syncReads.push(path); return wav; },
      path => { syncWrites.push(path); return true; }), undefined);
    assert.deepEqual(syncReads, []);
    assert.deepEqual(syncWrites, []);
    const result = await run(args);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stderr.includes("Invalid loglevel"), result.stderr);
    assert.deepEqual(result.reads, []);
    assert.deepEqual(result.writes, []);
    assert.equal(result.volume.readFileSync("/out.wav", "utf8"), "KEEP");
  });
}

it("validates the -v alias even after an output argument", async () => {
  const args = ["-y", "-i", "/in.wav", "/out.wav", "-v", "banana"];
  const result = await run(args);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes("Invalid loglevel"), result.stderr);
  assert.deepEqual(result.reads, []);
  assert.deepEqual(result.writes, []);
  assert.equal(result.volume.readFileSync("/out.wav", "utf8"), "KEEP");
});

for (const level of ["quiet", "warning", "16", "level+info", "repeat+level", "-8", "+16", " 16", "0016", ""]) {
  it(`accepts loglevel ${JSON.stringify(level)} without changing PCM`, async () => {
    const result = await run(["-loglevel", level, "-y", "-i", "/in.wav", "/out.wav"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const audio = parseWav(result.volume.readFileSync("/out.wav") as Buffer).tracks[0]!.decodedAudio!;
    assert.deepEqual(Array.from(audio.channelData[0]!), Array.from(samples));
    assert.ok(result.reads.includes("/in.wav"));
    assert.ok(result.writes.includes("/out.wav"));
  });
}

it("retains the -v alias with a valid level", async () => {
  const result = await run(["-v", "level+info", "-y", "-i", "/in.wav", "/out.wav"]);
  assert.equal(result.exitCode, 0, result.stderr);
});

for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxMemoryBytes: 1 }]) {
  it(`retains ${Object.keys(limits)[0]} with valid loglevel flags`, async () => {
    const result = await run(["-v", "level+info", "-y", "-i", "/in.wav", "/out.wav"], { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), result.stderr);
    assert.deepEqual(result.writes, []);
    assert.equal(result.volume.readFileSync("/out.wav", "utf8"), "KEEP");
  });
}

it("retains cancellation with valid loglevel flags", async () => {
  const reason = new Error("cancel loglevel input");
  await assert.rejects(run(["-v", "level+info", "-y", "-i", "/in.wav", "/out.wav"], {},
    AbortSignal.abort(reason)), error => error === reason);
});

for (const limits of [{ maxFrames: 0 }, { maxSamplesPerTrack: 0 }]) {
  it(`retains ${Object.keys(limits)[0]} for one image with valid loglevel flags`, async () => {
    const volume = Volume.fromJSON({ "/in.ppm": "P6\n1 1\n255\nabc", "/out.png": "KEEP" });
    const writes: string[] = [];
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits }), {
      args: ["-v", "level+info", "-y", "-i", "/in.ppm", "/out.png"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume, memory => observeFiles(memory, { create(path) { writes.push(path); } }));
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.deepEqual(writes, []);
    assert.equal(volume.readFileSync("/out.png", "utf8"), "KEEP");
  });
}

it("keeps valid loglevel flags in the synchronous copy path", () => {
  let output: Uint8Array | undefined;
  assert.equal(evalSyncFfmpeg(["-y", "-v", "level+info", "-i", "/in.wav", "-c:a", "copy", "/out.wav"], undefined,
    () => wav, (_path, bytes) => { output = bytes; return true; }), "");
  assert.ok(output);
  assert.deepEqual(Array.from(parseWav(output).tracks[0]!.decodedAudio!.channelData[0]!), Array.from(samples));
});

it("rejects a missing loglevel argument before media access", async () => {
  const result = await run(["-y", "-i", "/in.wav", "/out.wav", "-loglevel"]);
  assert.equal(result.exitCode, 234);
  assert.ok(result.stderr.includes("Missing argument"), result.stderr);
  assert.deepEqual(result.reads, []);
  assert.deepEqual(result.writes, []);
});
