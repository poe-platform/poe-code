import { encodeG726 } from "./containers/au-g726.js";
import { type MediaBudgetTracker, type MediaSample, type MediaTrack } from "./types.js";

export function encodeG726Track(track: MediaTrack, budget: MediaBudgetTracker, bitrate = 32000): MediaTrack {
  const audio = track.decodedAudio;
  if (!audio || audio.channels !== 1 || audio.sampleRate !== 8000) {
    throw new Error("G.726 encoding requires mono 8000 Hz PCM");
  }
  const width = Math.round(bitrate / audio.sampleRate);
  const bits = width <= 2 ? 2 : width === 3 ? 3 : width === 4 ? 4 : 5;
  const frameSize = [4096, 2736, 2048, 1640][bits - 2]!;
  const count = audio.channelData[0]!.length;
  budget.checkSamples(Math.ceil(count / frameSize));
  budget.checkDuration(count / audio.sampleRate);
  budget.checkOutputBytes(Math.ceil(count * bits / 8));
  const data = encodeG726(audio.channelData[0]!, bits, budget);
  const samples: MediaSample[] = [];
  for (let start = 0; start < count; start += frameSize) {
    const duration = Math.min(frameSize, count - start);
    const packet = data.subarray(start * bits / 8, Math.ceil((start + duration) * bits / 8));
    samples.push({ data: packet, size: packet.length, pts: start, dts: start, cts: 0,
      duration, isKeyframe: true, sampleDescriptionIndex: 1 });
  }
  return { ...track, timescale: audio.sampleRate, duration: count, samples, decodedAudio: undefined, editList: undefined,
    codecDescriptions: [{ formatFourCC: "ms\0E", codecName: "adpcm_g726", sampleRate: audio.sampleRate,
      channels: 1, bitsPerSample: bits }] };
}
