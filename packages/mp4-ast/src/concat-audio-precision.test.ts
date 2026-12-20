import assert from "node:assert/strict";
import { it } from "node:test";
import { parseRawAudio } from "./containers/raw-audio.js";
import { concatMp4 } from "./mp4.js";
import { MediaBudgetTracker, MediaLimitExceededError } from "./types.js";

const values = [
  0.5000000149011612, 0.5000000447034836, -0.5000000149011612,
  -0.5000000447034836, 0.1250000037252903, -0.2500000074505806,
  9.094947017729282e-13
];

for (const constructors of [
  [Float64Array, Float64Array],
  [Float32Array, Float32Array],
  [Float32Array, Float64Array],
  [Float64Array, Float32Array]
] as const) {
  for (const channels of [1, 2]) {
    const name = constructors.map(array => array.name).join(" + ");
    const docs = constructors.map(ArrayType => {
      const input = Buffer.alloc(values.length * channels * 8);
      values.forEach((value, frame) => {
        for (let channel = 0; channel < channels; channel++) {
          input.writeDoubleLE(channel === 0 ? value : -value, (frame * channels + channel) * 8);
        }
      });
      const doc = parseRawAudio(input, "f64le", { sampleRate: 8000, channels });
      const track = doc.tracks[0]!;
      return { ...doc, tracks: [{ ...track, decodedAudio: {
        ...track.decodedAudio!,
        channelData: track.decodedAudio!.channelData.map(channel => ArrayType.from(channel))
      } }] };
    });
    const OutputArray = constructors.every(array => array === Float32Array) ? Float32Array : Float64Array;
    const bytes = values.length * docs.length * channels * OutputArray.BYTES_PER_ELEMENT;

    it(`concat preserves exact samples and memory accounting for ${name}, ${channels} channels`, () => {
      const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
      const joined = concatMp4(docs, { budget });
      const audio = joined.tracks[0]!.decodedAudio!;
      for (let channel = 0; channel < channels; channel++) {
        assert.deepEqual(audio.channelData[channel], OutputArray.from(docs.flatMap(doc =>
          Array.from(doc.tracks[0]!.decodedAudio.channelData[channel]!)
        )));
      }
      assert.equal(audio.sampleRate, 8000);
      assert.equal(audio.channels, channels);
      assert.equal(joined.tracks[0]!.duration, values.length * docs.length);
      assert.equal(budget.getStats().currentMemoryBytes, bytes);
      assert.equal(budget.getStats().peakMemoryBytes, bytes);
    });

    it(`concat rejects insufficient memory for ${name}, ${channels} channels`, () => {
      assert.throws(() => concatMp4(docs, { limits: { maxMemoryBytes: bytes - 1 } }), {
        name: MediaLimitExceededError.name,
        limitName: "maxMemoryBytes",
        actualValue: bytes,
        limitValue: bytes - 1
      });
    });
  }
}
