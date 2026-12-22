import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { mp3Ast, serializeWav, parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const samples = Float64Array.from({ length: 11025 }, (_, i) =>
  0.3 * Math.sin(2 * Math.PI * 440 * i / 44100) + 0.2 * Math.sin(2 * Math.PI * 7319 * i / 44100));

async function convert(options: string[], sync = false, channels = 1, output = true) {
  const volume = Volume.fromJSON({});
  volume.writeFileSync("/in.wav", encodeWav({ sampleRate: 44100, channels: Array.from({ length: channels }, () => samples) }));
  const args = ["-v", "error", "-y", "-i", "/in.wav", ...options, ...(output ? ["/out.mp3"] : [])];
  if (sync) {
    const result = evalSyncFfmpeg(args, undefined,
      path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
    if (result !== undefined) {
      assert.equal(result, "");
      return { volume, exitCode: 0, stderr: "" };
    }
    assert.equal(volume.existsSync("/out.mp3"), false, "fallback must not write output");
  }
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { volume, exitCode: result.exitCode, stderr };
}

for (const [sync, codec, channels] of [[false, undefined, 1], [false, "libmp3lame", 2], [true, "libmp3lame", 1], [true, undefined, 2]] as const) {
  it(`encodes MP3 quality with ${sync ? "sync/fallback" : "async"} ${codec ?? "default"}`, async () => {
    const outputs = [];
    for (const quality of ["0", "2.5", "9"]) {
      const { volume, exitCode, stderr } = await convert([...(codec ? ["-c:a", codec] : []), "-q:a", quality], sync, channels);
      assert.equal(exitCode, 0, stderr);
      const bytes = volume.readFileSync("/out.mp3") as Buffer;
      const doc = mp3Ast().parse(bytes);
      const audio = parseWav(serializeWav(doc)).tracks[0]!.decodedAudio!;
      assert.equal(audio.sampleRate, 44100);
      assert.equal(audio.channels, channels);
      for (const channel of audio.channelData) {
        assert.equal(channel.length, samples.length);
        assert.ok(channel.some(value => Math.abs(value) > 0.1));
      }
      outputs.push(bytes);
    }
    assert.ok(outputs[0]!.length > outputs[2]!.length, "higher quality should retain more audio data");
    assert.notDeepEqual(outputs[0], outputs[1]);
    assert.notDeepEqual(outputs[1], outputs[2]);
  });
}

for (const option of ["-q:a", "-aq"]) {
  for (const value of [undefined, "", "garbage", "2junk", "NaN", "Infinity"]) {
    it(`rejects invalid audio quality ${option} ${JSON.stringify(value)} without output`, async () => {
      const { volume, exitCode, stderr } = await convert([option, ...(value === undefined ? [] : [value])], true);
      assert.notEqual(exitCode, 0);
      assert.match(stderr, /quality|value/i);
      assert.equal(volume.existsSync("/out.mp3"), false);
    });
  }
}

for (const sync of [false, true]) {
  it(`accepts the audio bitrate alias with ${sync ? "sync/fallback" : "async"} conversion`, async () => {
    const outputs = [];
    for (const rate of ["32000", "64000"]) {
      const control = await convert(["-c:a", "libmp3lame", "-b:a", rate], sync, 2);
      const alias = await convert(["-c:a", "libmp3lame", "-ab", rate], sync, 2);
      assert.equal(control.exitCode, 0, control.stderr);
      assert.equal(alias.exitCode, 0, alias.stderr);
      const bytes = alias.volume.readFileSync("/out.mp3") as Buffer;
      assert.deepEqual(bytes, control.volume.readFileSync("/out.mp3"));
      outputs.push(bytes);
    }
    assert.ok(outputs[1]!.length > outputs[0]!.length);
  });

  it(`honors fixed MP3 bitrate with ${sync ? "sync/fallback" : "async"} conversion`, async () => {
    for (const [rate, bitrateIndex] of [["128k", 9], ["192k", 11]] as const) {
      const { volume, exitCode, stderr } = await convert(["-c:a", "libmp3lame", "-b:a", rate], sync);
      assert.equal(exitCode, 0, stderr);
      const doc = mp3Ast().parse(volume.readFileSync("/out.mp3") as Buffer);
      assert.ok(doc.tracks[0]!.samples.length);
      for (const { data } of doc.tracks[0]!.samples) assert.equal(data[2]! >> 4, bitrateIndex);
      const audio = parseWav(serializeWav(doc)).tracks[0]!.decodedAudio!;
      assert.equal(audio.sampleRate, 44100);
      assert.equal(audio.channels, 1);
      assert.equal(audio.channelData[0]!.length, samples.length);
    }
  });
}

for (const option of ["-q:a", "-aq"]) {
  it(`rejects a missing ${option} argument before writing output`, async () => {
    const { volume, exitCode, stderr } = await convert([option], true, 1, false);
    assert.notEqual(exitCode, 0);
    assert.match(stderr, /quality|value/i);
    assert.equal(volume.existsSync("/out.mp3"), false);
  });
}

for (const value of [undefined, "", "garbage"]) {
  it(`rejects invalid audio bitrate alias ${JSON.stringify(value)} without output`, async () => {
    const { volume, exitCode, stderr } = await convert(["-ab", ...(value === undefined ? [] : [value])], true, 1, value !== undefined);
    assert.notEqual(exitCode, 0);
    assert.match(stderr, /Invalid audio bitrate/);
    assert.equal(volume.existsSync("/out.mp3"), false);
  });
}

it("keeps fixed bitrate MP3 conversion within the command memory limit", async () => {
  const volume = Volume.fromJSON({});
  volume.writeFileSync("/in.wav", encodeWav({ sampleRate: 44100, channels: [samples] }));
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: 1 } }), {
    args: ["-v", "error", "-i", "/in.wav", "-b:a", "192k", "/out.mp3"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /maxMemoryBytes/);
  assert.equal(volume.existsSync("/out.mp3"), false);
});

it("supports the qscale audio alias", async () => {
  const quality = await convert(["-q:a", "2"]);
  const alias = await convert(["-qscale:a", "2"], true);
  assert.equal(alias.exitCode, 0, alias.stderr);
  assert.deepEqual(alias.volume.readFileSync("/out.mp3"), quality.volume.readFileSync("/out.mp3"));
});

it("keeps the legacy audio quality alias scoped to its output through sync fallback", async () => {
  const quality = await convert(["-q:a", "2.5"]);
  const defaultQuality = await convert([]);
  const alias = await convert(["/before.mp3", "-aq", "2.5", "/selected.mp3"], true);
  assert.equal(alias.exitCode, 0, alias.stderr);
  assert.deepEqual(alias.volume.readFileSync("/selected.mp3"), quality.volume.readFileSync("/out.mp3"));
  assert.deepEqual(alias.volume.readFileSync("/before.mp3"), defaultQuality.volume.readFileSync("/out.mp3"));
  assert.deepEqual(alias.volume.readFileSync("/out.mp3"), defaultQuality.volume.readFileSync("/out.mp3"));
  assert.notDeepEqual(quality.volume.readFileSync("/out.mp3"), defaultQuality.volume.readFileSync("/out.mp3"));
});
