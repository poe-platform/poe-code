import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { mp3Ast, parseWav } from "./containers/adapters.js";
import { decodeMp3Track } from "./mp3.js";

for (const count of [0, 2]) {
  it(`rejects MP3 output with ${count} audio streams`, () => {
    const doc = parseWav(encodeWav({ sampleRate: 8000, channels: [new Float64Array(80)] }));
    const tracks = Array.from({ length: count }, () => doc.tracks[0]!);
    assert.throws(() => mp3Ast().serialize({ ...doc, tracks }), /exactly one audio track/);
  });
}

for (const [sampleRate, channels, count] of [[44100, 1, 44100], [48000, 2, 4097], [8000, 1, 9]] as const) {
  it(`encodes MP3 with ${count} samples at ${sampleRate} Hz and ${channels} channels`, () => {
    const input = Array.from({ length: channels }, (_, channel) => Float64Array.from({ length: count },
      (_, i) => 0.5 * Math.sin(2 * Math.PI * (440 + channel * 220) * i / sampleRate)));
    const plugin = mp3Ast();
    const bytes = plugin.serialize(parseWav(encodeWav({ sampleRate, channels: input })));
    const track = plugin.parse(bytes).tracks[0]!;
    const audio = decodeMp3Track(track);
    assert.equal(audio.channels, channels);
    assert.equal(audio.sampleRate, sampleRate);
    for (let channel = 0; channel < channels; channel++) {
      const actual = audio.channelData[channel]!;
      assert.equal(actual.length, count);
      assert.ok(actual.some(value => Math.abs(value) > 0.01));
      if (count > 1000) {
        const error = Array.from(actual).reduce((sum, value, i) => sum + (value - input[channel]![i]!) ** 2, 0) / count;
        assert.ok(error < 0.005, `mean square error ${error}`);
      }
    }
  });
}

it("passes MP3 quality to the encoder and preserves presentation duration", () => {
  const doc = parseWav(encodeWav({ sampleRate: 44100, channels: [Float64Array.from({ length: 11025 },
    (_, i) => 0.3 * Math.sin(i * 0.1) + 0.2 * Math.sin(i * 1.1))] }));
  const plugin = mp3Ast();
  const outputs = [0, 9].map(audioQuality => plugin.serialize(doc, { audioQuality }));
  assert.ok(outputs[0]!.length > outputs[1]!.length);
  for (const bytes of outputs) {
    const audio = decodeMp3Track(plugin.parse(bytes).tracks[0]!);
    assert.equal(audio.sampleRate, 44100);
    assert.equal(audio.channels, 1);
    assert.equal(audio.channelData[0]!.length, 11025);
    assert.ok(audio.channelData[0]!.some(sample => Math.abs(sample) > 0.1));
  }
});
