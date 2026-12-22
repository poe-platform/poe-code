import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { aacAst, decodeAacFrames, decodeAacTrack, parseMp4, parseWav, serializeWav } from "./index.js";

// FFmpeg 7.0.2 recordings from safe-bash-rust's audio-compat fixtures.
// HE-AAC: four packets from samples.ffmpeg.org/A-codecs/AAC/ct_nero-heaac.mp4.
// References: ffmpeg -y -i INPUT -f f32le OUTPUT (all samples, including the tail).
const fixtures: Record<string, string> = JSON.parse(gunzipSync(
  readFileSync(new URL("./fixtures/aac-compat.json.gz", import.meta.url))).toString());

for (const [input, reference, sampleRate, channels] of [
  ["he.aac", "he.f32", 44100, 2],
  ["he.m4a", "he-mp4.f32", 44100, 2],
  ["lc.aac", "lc.f32", 44100, 2],
  ["main.aac", "main.f32", 44100, 2],
  ["surround.aac", "surround.f32", 44100, 6]
] as const) {
  it(`decodes the complete native AAC waveform for ${input}`, () => {
    const bytes = Buffer.from(fixtures[input]!, "base64");
    const doc = input.endsWith("m4a") ? parseMp4(bytes) : aacAst().parse(bytes);
    const track = doc.tracks[0]!;
    const timing = track.samples.map(sample => [sample.pts, sample.duration]);
    const expected = Buffer.from(fixtures[reference]!, "base64");
    const audio = decodeAacTrack(doc, track, true);
    assert.equal(audio.sampleRate, sampleRate);
    assert.equal(audio.channels, channels);
    assert.equal(audio.channelData[0]!.length, expected.length / channels / 4);
    for (let i = 0; i < expected.length / 4; i++) {
      const actual = audio.channelData[i % channels]![Math.floor(i / channels)]!;
      assert.ok(Number.isFinite(actual));
      assert.ok(Math.abs(actual - expected.readFloatLE(i * 4)) < 3e-5, `sample ${i}`);
    }
    assert.deepEqual(track.samples.map(sample => [sample.pts, sample.duration]), timing);
    if (input.startsWith("he.")) {
      assert.equal(audio.channelData[0]!.length, 8192);
      assert.equal(track.codecDescriptions[0]!.sampleRate, 22050);
      const frames = [...decodeAacFrames(track)];
      assert.deepEqual(frames.map(frame => frame.pts), track.samples.map(sample => sample.pts));
      assert.ok(frames.every(frame => frame.sampleRate === 44100 && frame.channelData[0]!.length === 2048));
    }
  });
}

for (const input of ["he.aac", "he.m4a"]) {
  it(`writes the decoded HE-AAC rate into WAV for ${input}`, () => {
    const bytes = Buffer.from(fixtures[input]!, "base64");
    const doc = input.endsWith("m4a") ? parseMp4(bytes) : aacAst().parse(bytes);
    const track = doc.tracks[0]!;
    const decodedAudio = decodeAacTrack(doc, track);
    for (const source of [doc, { ...doc, tracks: [{ ...track, decodedAudio }] }]) {
      const output = parseWav(serializeWav(source, { audioCodec: "pcm_f32le" })).tracks[0]!.decodedAudio!;
      assert.equal(output.sampleRate, 44100);
      assert.equal(output.channels, 2);
      assert.deepEqual(output.channelData, decodedAudio.channelData);
    }
  });
}

it("applies HE-AAC silence, priming and multiple edits in their container time bases", () => {
  const doc = aacAst().parse(Buffer.from(fixtures["he.aac"]!, "base64"));
  const track = doc.tracks[0]!;
  const full = decodeAacTrack(doc, track);
  const edited = { ...track, editList: [
    { segmentDuration: 100, mediaTime: -1, mediaRateInteger: 1, mediaRateFraction: 0 },
    { segmentDuration: 500, mediaTime: 1024, mediaRateInteger: 1, mediaRateFraction: 0 },
    { segmentDuration: 1000, mediaTime: 2048, mediaRateInteger: 1, mediaRateFraction: 0 }
  ] };
  const exact = decodeAacTrack(doc, edited);
  const retained = decodeAacTrack(doc, edited, true);
  for (let channel = 0; channel < 2; channel++) {
    assert.deepEqual(exact.channelData[channel], Float32Array.from([
      ...new Float32Array(200), ...full.channelData[channel]!.slice(2048, 3048),
      ...full.channelData[channel]!.slice(4096, 6096)
    ]));
    assert.deepEqual(retained.channelData[channel], Float32Array.from([
      ...new Float32Array(200), ...full.channelData[channel]!.slice(2048, 3048),
      ...full.channelData[channel]!.slice(4096, 6144)
    ]));
  }
  assert.throws(() => decodeAacTrack(doc, { ...track, duration: 2 ** 30 }), /AAC PCM dimensions/);
  assert.throws(() => decodeAacTrack(doc, { ...track, samples: track.samples.filter((_, i) => i !== 1) }), /complete presentation/);
});
