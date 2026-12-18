import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const input = Buffer.from("01000200030004000500060007000800", "hex");
const sentinel = Buffer.from("existing output");

function argumentsFor(value: string, option = "-ar", beforeInput = false) {
  return ["-y", "-v", "error", "-f", "s16le", "-ac", "1", "-ar", "8000",
    ...(beforeInput ? [option, value] : []), "-i", "/in.raw",
    ...(beforeInput ? [] : [option, value]), "/out.wav"];
}

async function run(args: string[], options: Parameters<typeof createFfmpegCommand>[0] = {},
  signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.raw": input, "/out.wav": sentinel });
  const reads: string[] = [], writes: string[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, {
    read(path, bytes) { reads.push(path); return bytes; },
    create(path) { writes.push(path); },
    write(path) { writes.push(path); }
  }));
  return { ...result, volume, reads, writes, stderr };
}

// FFmpeg n7.0.2 fftools/cmdutils.c parse_number consumes the whole av_strtod
// value and rejects values outside INT_MIN..INT_MAX or with a fractional part.
for (const beforeInput of [true, false]) {
  for (const option of ["-ar", "-ar:a:0"]) {
    for (const value of ["8000junk", "8000.5", "banana", "NaN", "Infinity", "2147483648",
      "-2147483649", "-1", "-2147483648", "8000 ", "0b1000", "0o1000", " "]) {
      it(`rejects ${beforeInput ? "input" : "output"} ${option} ${JSON.stringify(value)} before media I/O`, async () => {
        const args = argumentsFor(value, option, beforeInput);
        let syncReads = 0, syncWrites = 0;
        assert.equal(evalSyncFfmpeg(args, undefined,
          () => { syncReads++; return input; },
          () => { syncWrites++; return true; }), undefined);
        assert.equal(syncReads, 0);
        assert.equal(syncWrites, 0);
        const result = await run(args);
        assert.notEqual(result.exitCode, 0);
        assert.ok(result.stderr.includes("sample rate"), result.stderr);
        assert.deepEqual(result.reads, []);
        assert.deepEqual(result.writes, []);
        assert.deepEqual(result.volume.readFileSync("/out.wav"), sentinel);
      });
    }
    for (const value of ["8000", "8e3", "8000.0", "+8000", "0x1f40"]) {
      it(`uses 8000 Hz for ${beforeInput ? "input" : "output"} ${option} ${value}`, async () => {
        const args = argumentsFor(value, option, beforeInput);
        const result = await run(args);
        assert.equal(result.exitCode, 0, result.stderr);
        const audio = parseWav(result.volume.readFileSync("/out.wav") as Buffer).tracks[0]!.decodedAudio!;
        assert.equal(audio.sampleRate, 8000);
        assert.equal(audio.channelData[0]!.length, 8);
        const volume = Volume.fromJSON({ "/in.raw": input });
        assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), beforeInput ? "" : undefined);
        if (beforeInput) assert.deepEqual(volume.readFileSync("/out.wav"), result.volume.readFileSync("/out.wav"));
        else assert.equal(volume.existsSync("/out.wav"), false);
      });
    }
  }
}

for (const beforeInput of [true, false]) {
  it(`keeps zero as an unspecified ${beforeInput ? "input" : "output"} sample rate`, async () => {
    const result = await run(argumentsFor("0", "-ar", beforeInput));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(parseWav(result.volume.readFileSync("/out.wav") as Buffer).tracks[0]!.decodedAudio!.sampleRate,
      beforeInput ? 44100 : 8000);
  });
}

for (const limits of [{ maxInputBytes: 15 }, { maxOutputBytes: 1 }, { maxMemoryBytes: 1 },
  { maxSamplesPerTrack: 0 }]) {
  it(`retains ${Object.keys(limits)[0]} with exponential sample rates`, async () => {
    const result = await run(argumentsFor("8e3"), { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), result.stderr);
    assert.deepEqual(result.writes, []);
    assert.deepEqual(result.volume.readFileSync("/out.wav"), sentinel);
  });
}

it("retains the frame limit with a valid sample rate", async () => {
  const result = await run(["-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "1x1",
    "-i", "/in.raw", "-ar", "8e3", "-f", "rawvideo", "/out.wav"], { limits: { maxFrames: 0 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("maxFrames"), result.stderr);
  assert.deepEqual(result.writes, []);
});

it("retains cancellation before reading media for a valid sample rate", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel sample-rate conversion");
  controller.abort(reason);
  await assert.rejects(run(argumentsFor("8e3"), {}, controller.signal), error => error === reason);
});
