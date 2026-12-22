import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { mp3Ast, parseWav } from "./containers/adapters.js";
import { decodeMp3Track } from "./mp3.js";

// Recorded FFmpeg 7.0.2 rates: MPEG-2 clamps a 192k request to 160k.
for (const [sampleRate, channels, count] of [
  [44100, 1, 11025], [44100, 2, 11025], [48000, 1, 12000],
  [32000, 2, 8000], [22050, 1, 5512]
] as const) {
  for (const kbps of [128, 192]) {
    it(`encodes every MP3 frame at ${kbps}k for ${sampleRate} Hz / ${channels} channels`, () => {
      const input = Array.from({ length: channels }, (_, channel) => Float64Array.from({ length: count },
        (_, i) => 0.3 * Math.sin(2 * Math.PI * (440 + channel * 220) * i / sampleRate)));
      const plugin = mp3Ast();
      const bytes = plugin.serialize(parseWav(encodeWav({ sampleRate, channels: input })), { audioBitrate: kbps * 1000 });
      const track = plugin.parse(bytes).tracks[0]!;
      assert.ok(track.samples.length > 0);
      // Parsed audio packets exclude ID3 and the Xing/Info frame.
      for (const { data } of track.samples) {
        const version = (data[1]! >> 3) & 3;
        assert.equal(version, sampleRate === 22050 ? 2 : 3);
        const rates = version === 3
          ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
          : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
        assert.equal(rates[data[2]! >> 4], sampleRate === 22050 ? Math.min(kbps, 160) : kbps);
      }
      const audio = decodeMp3Track(track);
      assert.equal(audio.sampleRate, sampleRate);
      assert.equal(audio.channels, channels);
      for (const channel of audio.channelData) {
        assert.equal(channel.length, count);
        assert.ok(channel.some(value => Math.abs(value) > 0.1));
      }
    });
  }
}
