import type { MediaAstRegistry, MediaBudgetTracker, MediaTrack } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { audioSpeakerMasks, parseAudioChannelLayout } from "./audio-channel-layout.js";

export async function seekAmovieWav(track: MediaTrack, seek: number, registry: MediaAstRegistry,
  budget: MediaBudgetTracker, signal?: AbortSignal): Promise<MediaTrack> {
  const codec = track.codecDescriptions[0];
  const decoder = codec?.codecName?.startsWith("pcm_")
    ? registry.findByFormatName(codec.codecName.slice(4)) : undefined;
  if (!decoder || !codec?.sampleRate || !codec.channels || !codec.bitsPerSample) {
    throw new Error("amovie: seeking requires supported PCM WAV audio");
  }
  const { sampleRate, channels, bitsPerSample } = codec;
  const width = channels * bitsPerSample / 8;
  const start = Math.min(track.duration, Math.round(seek * sampleRate));
  const length = Math.max(0, track.duration - start);
  // WAV seeks restart packetization at the requested sample, including mid-packet seeks.
  const packetFrames = 2 ** Math.floor(Math.log2(Math.max(1, Math.min(
    Math.floor(sampleRate / 10), Math.floor(0x7fffffff / width)))));
  budget.checkSamples(Math.ceil(length / packetFrames));
  budget.checkDuration(length / sampleRate);
  budget.allocateMemory(length * width + length * channels * 8);
  const pcm = new Uint8Array(length * width);
  const channelData = Array.from({ length: channels }, () => new Float64Array(length));
  for (const packet of track.samples) {
    await yieldTurn(signal);
    signal?.throwIfAborted();
    budget.checkCpu();
    const first = Math.max(start, packet.pts);
    const end = Math.min(track.duration, packet.pts + packet.duration);
    if (end <= first) continue;
    pcm.set(packet.data.subarray((first - packet.pts) * width, (end - packet.pts) * width), (first - start) * width);
  }
  const samples: MediaTrack["samples"][number][] = [];
  for (let offset = 0; offset < length; offset += packetFrames) {
    await yieldTurn(signal);
    signal?.throwIfAborted();
    budget.recordFrame(0, 0);
    signal?.throwIfAborted();
    budget.allocateMemory(96);
    const count = Math.min(packetFrames, length - offset);
    const data = pcm.subarray(offset * width, (offset + count) * width);
    const decoded = decoder.parse(data, { sampleRate, channels, budget }).tracks[0]!.decodedAudio!;
    signal?.throwIfAborted();
    for (let channel = 0; channel < channels; channel++) {
      channelData[channel]!.set(decoded.channelData[channel]!, offset);
      budget.releaseMemory(decoded.channelData[channel]!.byteLength);
    }
    samples.push({ data, size: data.length, dts: start + offset, pts: start + offset,
      cts: 0, duration: count, isKeyframe: true, sampleDescriptionIndex: 1 });
  }
  return { ...track, samples, editList: undefined, declaredSampleCount: undefined,
    decodedAudio: { sampleRate, channels, channelData,
      ...(codec.channelLayout === undefined ? {} : { channelMask: parseAudioChannelLayout(codec.channelLayout)
        .reduce((mask, name) => mask + audioSpeakerMasks[name]!, 0) }) } };
}
