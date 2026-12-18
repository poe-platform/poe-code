import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "@poe-code/mp4-ast";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const samples = Float64Array.from([0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 0]);
const input = Buffer.from(encodeWav({ sampleRate: 8000, channels: [samples] }, { float: true, bitsPerSample: 32 }));
const image = Buffer.from(encodeImage({ width: 1, height: 1, channels: 4,
  data: Uint8Array.from([255, 0, 0, 255]), format: "png", space: "srgb", depth: "uchar",
  density: 72, hasAlpha: true }, { format: "png" }).data);
const sentinel = Buffer.from("existing output");

async function run(args: string[], sync = false, options: Parameters<typeof createFfmpegCommand>[0] = {},
  signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.wav": input, "/in.png": image, "/in.raw": Buffer.from(new Float32Array(samples).buffer), "/in.gray": Buffer.from([127]), "/out.wav": sentinel });
  const reads: string[] = [], writes: string[] = [];
  let stderr = "";
  const result = sync ? evalSyncFfmpeg(args, undefined,
    path => { reads.push(path); return volume.readFileSync(path) as Buffer; },
    (path, bytes) => { writes.push(path); volume.writeFileSync(path, bytes); return true; })
    : await executeWithVolume(createFfmpegCommand(options), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume, memory => observeFiles(memory, {
      read(path, bytes) { reads.push(path); return bytes; },
      create(path) { writes.push(path); },
      write(path) { writes.push(path); }
    }));
  return { result, volume, reads, writes, stderr };
}

// FFmpeg n7.0.2: -c and -codec are input/output options. Before -i they
// select a decoder; the WAV output still defaults to pcm_s16le.
for (const sync of [false, true]) {
  for (const option of ["-c", "-codec"]) {
    for (const decoder of ["copy", "audit_unknown_decoder"]) {
      it(`rejects input ${option} ${decoder} before media I/O (sync=${sync})`, async () => {
        const outcome = await run(["-y", option, decoder, "-i", "/in.wav", "/out.wav"], sync);
        assert.deepEqual(outcome.result, sync ? undefined : { exitCode: 1 }, outcome.stderr);
        if (!sync) assert.ok(outcome.stderr.includes(`Unknown decoder '${decoder}'`), outcome.stderr);
        assert.deepEqual(outcome.reads, []);
        assert.deepEqual(outcome.writes, []);
        assert.deepEqual(outcome.volume.readFileSync("/out.wav"), sentinel);
      });
    }
    for (const encoder of [undefined, "copy", "pcm_s24le"]) {
      it(`keeps ${option} pcm_f32le input separate from ${encoder ?? "default"} output (sync=${sync})`, async () => {
        const outcome = await run(["-y", option, "pcm_f32le", "-i", "/in.wav",
          ...(encoder ? [option, encoder] : []), "/out.wav"], sync);
        assert.deepEqual(outcome.result, sync ? "" : { exitCode: 0 }, outcome.stderr);
        const track = parseWav(outcome.volume.readFileSync("/out.wav") as Buffer).tracks[0]!;
        assert.equal(track.codecDescriptions[0]!.codecName,
          encoder === "copy" ? "pcm_f32le" : encoder ?? "pcm_s16le");
        assert.deepEqual(track.decodedAudio!.channelData[0], new Float32Array(samples));
        assert.deepEqual(outcome.volume.readFileSync("/in.wav"), input);
      });
    }
  }
}

for (const limits of [{ maxInputBytes: 31 }, { maxOutputBytes: 1 },
  { maxMemoryBytes: 1 }, { maxSamplesPerTrack: 0 }]) {
  it(`retains ${Object.keys(limits)[0]} with an input decoder`, async () => {
    const outcome = await run(["-y", "-f", "f32le", "-ar", "8000", "-ac", "1",
      "-c", "pcm_f32le", "-i", "/in.raw", "/out.wav"], false, { limits });
    assert.deepEqual(outcome.result, { exitCode: 1 });
    assert.ok(outcome.stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), outcome.stderr);
    assert.deepEqual(outcome.writes, []);
    assert.deepEqual(outcome.volume.readFileSync("/out.wav"), sentinel);
  });
}

it("retains the frame limit with an input decoder", async () => {
  const outcome = await run(["-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "1x1",
    "-c", "rawvideo", "-i", "/in.gray", "-f", "rawvideo", "/out.wav"], false, { limits: { maxFrames: 0 } });
  assert.deepEqual(outcome.result, { exitCode: 1 });
  assert.ok(outcome.stderr.includes("maxFrames"), outcome.stderr);
  assert.deepEqual(outcome.writes, []);
});

it("retains cancellation before reading media with an input decoder", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel input decoding");
  controller.abort(reason);
  await assert.rejects(run(["-y", "-c", "pcm_f32le", "-i", "/in.wav", "/out.wav"], false, {}, controller.signal),
    error => error === reason);
});

for (const sync of [false, true]) {
  it(`uses the last bare input decoder and resets stream-specific choices (sync=${sync})`, async () => {
    const outcome = await run(["-y", "-c:a", "copy", "-c:v", "copy", "-c", "copy",
      "-codec", "pcm_f32le", "-i", "/in.wav", "/out.wav"], sync);
    assert.deepEqual(outcome.result, sync ? "" : { exitCode: 0 }, outcome.stderr);
    assert.equal(parseWav(outcome.volume.readFileSync("/out.wav") as Buffer).tracks[0]!.codecDescriptions[0]!.codecName,
      "pcm_s16le");
  });
}

for (const option of ["-c", "-codec"]) {
  it(`uses ${option} png to decode an image pipe without changing the BMP output encoder`, async () => {
    const outcome = await run(["-y", "-f", "image2pipe", option, "png", "-i", "/in.png",
      "-f", "image2", "-c:v", "bmp", "/out.wav"]);
    assert.deepEqual(outcome.result, { exitCode: 0 }, outcome.stderr);
    assert.equal((outcome.volume.readFileSync("/out.wav") as Buffer).subarray(0, 2).toString(), "BM");
  });
}
