import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { allMediaAsts, createSyntheticMp4, parseMp4, parseWav, wavAst } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: PCM16 WAV accepts 1/0x1, rejects float tag 3 with
// status 183 and an empty output. MOV accepts sowt (also numeric), rejects twos.
for (const sync of [false, true]) {
  for (const [format, tag, valid] of [
    ["wav", undefined, true], ["wav", "1", true], ["wav", "0x1", true],
    ["wav", "01", true], ["wav", "+1", true], ["wav", "0", true], ["wav", "", true], ["wav", "3", false], ["wav", "zzzz", false],
    ["mov", "sowt", true], ["mov", "0x74776f73", true], ["mov", "twos", false],
    ["mov", "lpcm", true], ["s16le", "zzzz", true]
  ] as const) {
    it(`handles audio tag ${JSON.stringify(tag)} for ${format} (sync=${sync})`, async () => {
      const pcm = Buffer.from([0, 0, 1, 0, 255, 127, 0, 128]);
      const source = allMediaAsts().find(ast => ast.id === "s16le")!.parse(pcm, { sampleRate: 8000, channels: 1 });
      const input = Buffer.from(wavAst().serialize(source, { audioCodec: "copy" }));
      const volume = Volume.fromJSON({ "/in.wav": input, "/out": "old" });
      const args = ["-y", "-i", "/in.wav", "-c:a", "copy", "-threads", "1",
        ...(tag === undefined ? [] : ["-tag:a", tag]), "-f", format, "/out"];
      if (sync) {
        const result = evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
        assert.equal(result, valid ? "" : undefined);
        if (!valid) {
          assert.equal(volume.readFileSync("/out", "utf8"), "old");
          return;
        }
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, valid ? 0 : 183, stderr);
        if (!valid) {
          assert.match(stderr, /Tag .* incompatible with output codec/);
          assert.equal(volume.statSync("/out").size, 0);
          return;
        }
      }
      assert.deepEqual(volume.readFileSync("/in.wav"), input);
      const bytes = volume.readFileSync("/out") as Buffer;
      if (format === "s16le") assert.deepEqual(bytes, pcm);
      else {
        const track = (format === "wav" ? parseWav(bytes) : parseMp4(bytes, { decodeAudio: false })).tracks[0]!;
        assert.equal(track.codecDescriptions[0]!.formatFourCC, format === "wav" ? "\x01\0\0\0" : "sowt");
        assert.equal(track.codecDescriptions[0]!.codecName, "pcm_s16le");
        assert.deepEqual(Buffer.concat(track.samples.map(sample => sample.data)), pcm);
      }
    });
  }
}

// FFmpeg 7.0.2 rejects MOV float32 lpcm with status 183 and an empty file,
// accepts fl32, and normalizes PCM16 lpcm to sowt, for each tag spelling.
for (const [codec, tags, valid] of [
  ["pcm_f32le", ["lpcm", "1835233388", "0x6d63706c", "015530670154"], false],
  ["pcm_f32le", ["fl32", "842230886", "0x32336c66", "06214666146"], true],
  ["pcm_f32le", ["sowt"], false],
  ["pcm_s16le", ["lpcm", "1835233388", "0x6d63706c", "015530670154"], true]
] as const) {
  for (const tag of tags) {
    it(`validates MOV ${codec} tag ${tag} before writing media`, async () => {
      const pcm = Buffer.alloc(128);
      for (let i = 0; i < 64; i++) pcm.writeInt16LE((i % 17 - 8) * 3072, i * 2);
      const volume = Volume.fromJSON({ "/in": pcm, "/out": "old" });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-c:a", codec, "-tag:a", tag, "-f", "mov", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, valid ? 0 : 183, stderr);
      assert.deepEqual(volume.readFileSync("/in"), pcm);
      const bytes = volume.readFileSync("/out") as Buffer;
      if (!valid) {
        assert.equal(bytes.length, 0);
        assert.ok(stderr.includes(`Tag ${tag} incompatible with output codec ${codec}`));
      } else {
        assert.ok(bytes.length > 0);
        if (codec === "pcm_s16le") {
          const track = parseMp4(bytes, { decodeAudio: false }).tracks[0]!;
          assert.equal(track.codecDescriptions[0]!.formatFourCC, "sowt");
          assert.deepEqual(Buffer.concat(track.samples.map(sample => sample.data)), pcm);
        }
      }
    });
  }
}

for (const limits of [{ maxCpuMs: 0 }, { maxMemoryBytes: 64 }]) {
  it(`bounds MOV tag processing with ${Object.keys(limits)[0]}`, async t => {
    let now = 0;
    t.mock.method(Date, "now", () => now++);
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(128) });
    let stderr = "";
    const execution = executeWithVolume(createFfmpegCommand({ limits }), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-c:a", "pcm_f32le", "-tag:a", "lpcm", "-f", "mov", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    if ("maxCpuMs" in limits) await assert.rejects(execution, { limitName: "maxCpuMs" });
    else {
      assert.notEqual((await execution).exitCode, 0);
      assert.ok(stderr.includes("maxMemoryBytes"), stderr);
    }
    assert.ok(!volume.existsSync("/out") || volume.statSync("/out").size === 0);
  });
}

for (const [codec, tag, expected] of [["pcm_f32le", "3", 0], ["pcm_f32le", "1", 183]] as const) {
  it(`validates tag ${tag} against output encoder ${codec}`, async () => {
    const volume = Volume.fromJSON({});
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-t", "0.01", "-c:a", codec, "-tag:a", tag, "/out.wav"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, expected, stderr);
    const bytes = volume.readFileSync("/out.wav") as Buffer;
    if (expected) assert.equal(bytes.length, 0);
    else {
      const track = parseWav(bytes).tracks[0]!;
      assert.equal(track.codecDescriptions[0]!.codecName, codec);
      assert.equal(track.codecDescriptions[0]!.formatFourCC, "\x03\0\0\0");
      assert.equal(track.duration, 80);
    }
  });
}

it("reports a missing audio tag without modifying output", async () => {
  const volume = Volume.fromJSON({ "/out.wav": "old" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "/out.wav", "-tag:a"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /Missing value for -tag:a/);
  assert.equal(volume.readFileSync("/out.wav", "utf8"), "old");
});

for (const sync of [false, true]) {
  for (const tag of ["mp4a", "zzzz"]) {
    it(`checks AAC tag ${tag} in MP4 (sync=${sync})`, async () => {
      const input = Buffer.from(createSyntheticMp4({ width: 16, height: 16, frameCount: 1, includeAudio: true }));
      const volume = Volume.fromJSON({ "/in.mp4": Buffer.from(input) });
      const args = ["-y", "-i", "/in.mp4", "-c", "copy", "-tag:a", tag, "/out.mp4"];
      if (sync) {
        const result = evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
        assert.equal(result, tag === "mp4a" ? "" : undefined);
        if (tag !== "mp4a") { assert.equal(volume.existsSync("/out.mp4"), false); return; }
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, tag === "mp4a" ? 0 : 183, stderr);
        if (tag !== "mp4a") { assert.equal(volume.statSync("/out.mp4").size, 0); return; }
      }
      const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer, { decodeAudio: false });
      const original = parseMp4(input, { decodeAudio: false });
      assert.equal(output.tracks.find(track => track.type === "audio")!.codecDescriptions[0]!.formatFourCC, "mp4a");
      assert.deepEqual(output.tracks.map(track => track.samples.map(sample => sample.data)),
        original.tracks.map(track => track.samples.map(sample => sample.data)));
    });
  }
}
