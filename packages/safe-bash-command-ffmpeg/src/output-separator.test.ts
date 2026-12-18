import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const channels = [Float64Array.from([0.25, -0.25, 0.5, -0.5, 0.125, -0.125, 0, 0])];
const input = encodeWav({ sampleRate: 8000, channels });

async function run(outputs: string[], limits?: FfmpegCommandsOptions["limits"],
  signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.wav": Buffer.from(input), "/-out.wav": "KEEP" });
  const operations: string[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", cwd: "/", env: {}, signal,
    args: ["-y", "-i", "in.wav", ...outputs],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, {
    read(path, bytes) { operations.push(`read ${path}`); return bytes; },
    create(path) { operations.push(`create ${path}`); },
    write(path) { operations.push(`write ${path}`); }
  }));
  assert.deepEqual(volume.readFileSync("/in.wav"), Buffer.from(input));
  return { ...result, stderr, volume, operations };
}

// FFmpeg n7.0.2 fftools/cmdutils.c split_commandline: -- escapes the next
// output filename only; another -- renews the separator instead of naming a file.
for (const separators of [["--"], ["--", "--"]]) {
  it(`writes a dash-prefixed WAV after ${separators.join(" ")}`, async () => {
    const ordinary = await run(["ordinary.wav"]);
    const escaped = await run([...separators, "-out.wav"]);
    assert.equal(ordinary.exitCode, 0, ordinary.stderr);
    assert.equal(escaped.exitCode, 0, escaped.stderr);
    assert.deepEqual(escaped.volume.readFileSync("/-out.wav"), ordinary.volume.readFileSync("/ordinary.wav"));
    const audio = parseWav(escaped.volume.readFileSync("/-out.wav") as Buffer).tracks[0]!.decodedAudio!;
    assert.deepEqual(audio.channelData[0], Float32Array.from(channels[0]!));
    assert.equal(audio.sampleRate, 8000);
    assert.deepEqual(escaped.operations, ["read /in.wav", "create /-out.wav", "write /-out.wav"]);
  });
}

it("treats a recognized option as a filename and resumes options for the next output", async () => {
  const result = await run(["-f", "wav", "--", "-help", "-af", "volume=0", "--", "-out.wav"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const first = parseWav(result.volume.readFileSync("/-help") as Buffer).tracks[0]!.decodedAudio!;
  const second = parseWav(result.volume.readFileSync("/-out.wav") as Buffer).tracks[0]!.decodedAudio!;
  assert.deepEqual(first.channelData[0], Float32Array.from(channels[0]!));
  assert.ok(second.channelData[0]!.every(sample => sample === 0));
  assert.equal(result.operations.filter(operation => operation === "read /in.wav").length, 1);
});

for (const outputs of [["--"], ["--", "--"]]) {
  it(`does not invent an output for trailing ${outputs.join(" ")}`, async () => {
    const result = await run(outputs);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("output"), result.stderr);
    assert.deepEqual(result.operations, []);
    assert.equal(result.volume.readFileSync("/-out.wav", "utf8"), "KEEP");
  });
}

it("ignores a trailing separator after an output", async () => {
  const result = await run(["--", "-out.wav", "--"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.existsSync("/--"), false);
});

for (const later of [["-unknown"], ["-stats_period", "0"], ["-second.wav"]]) {
  it(`rejects later ${later.join(" ")} before reads, allocation, or writes`, async t => {
    const allocate = t.mock.method(MediaBudgetTracker.prototype, "allocateMemory");
    const result = await run(["--", "-out.wav", ...later]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(later[0]!.slice(1)), result.stderr);
    assert.deepEqual(result.operations, []);
    assert.equal(allocate.mock.callCount(), 0);
    assert.equal(result.volume.readFileSync("/-out.wav", "utf8"), "KEEP");
  });
}

for (const limit of ["maxInputBytes", "maxOutputBytes", "maxMemoryBytes"] as const) {
  it(`retains ${limit} for a dash-prefixed output`, async () => {
    const result = await run(["--", "-out.wav"], { [limit]: 1 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), result.stderr);
    assert.equal(result.volume.readFileSync("/-out.wav", "utf8"), "KEEP");
    assert.ok(result.operations.every(operation => operation.startsWith("read ")));
  });
}

it("retains cancellation for a dash-prefixed output", async () => {
  await assert.rejects(run(["--", "-out.wav"], undefined, AbortSignal.abort(new Error("cancelled"))),
    { message: "cancelled" });
});

for (const limit of ["maxFrames", "maxSamplesPerTrack"] as const) {
  for (const cap of [0, 1]) {
    it(`retains ${limit}=${cap} for a one-pixel dash-prefixed output`, async () => {
      const volume = Volume.fromJSON({ "/in.raw": Buffer.from([42]), "/-out.raw": "KEEP" });
      const operations: string[] = [];
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: { [limit]: cap } }), {
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        args: ["-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "1x1", "-i", "in.raw",
          "-f", "rawvideo", "--", "-out.raw"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume, memory => observeFiles(memory, {
        read(path, bytes) { operations.push(`read ${path}`); return bytes; },
        create(path) { operations.push(`create ${path}`); },
        write(path) { operations.push(`write ${path}`); }
      }));
      if (cap === 0) {
        assert.notEqual(result.exitCode, 0);
        assert.ok(stderr.includes(limit), stderr);
        assert.equal(volume.readFileSync("/-out.raw", "utf8"), "KEEP");
        assert.deepEqual(operations, ["read /in.raw"]);
      } else {
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(volume.readFileSync("/-out.raw"), Buffer.from([42]));
      }
    });
  }
}
