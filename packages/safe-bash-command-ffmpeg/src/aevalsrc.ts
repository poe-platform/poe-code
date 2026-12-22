import type { MediaBudgetTracker, MediaDocument, MediaTrack } from "@poe-code/mp4-ast";
import { parseHlsDuration } from "safe-bash-command-ffprobe/media";
import { audioSpeakerMasks, parseAudioChannelCount, parseAudioChannelLayout } from "./audio-channel-layout.js";
import { parseFilterExpressionSteps } from "./filter-expression.js";
import { compileFilterExpressionSteps, type FilterExpression } from "./filter-expression-syntax.js";

export function* expressionSourceSteps(argument: string, budget: MediaBudgetTracker, durationOverride?: number): Generator<void, MediaDocument> {
  const options: Record<string, string> = { exprs: "", nb_samples: "1024", sample_rate: "44100", duration: "-1", channel_layout: "" };
  const aliases: Record<string, string> = { n: "nb_samples", s: "sample_rate", d: "duration", c: "channel_layout" };
  let position = 0;
  for (const part of argument.split(":")) {
    const separator = part.indexOf("=");
    const option = separator < 0 ? Object.keys(options)[position++]! : part.slice(0, separator).trim();
    const key = aliases[option] ?? option;
    if (!Object.hasOwn(options, key)) throw new Error(`aevalsrc: unknown option ${option}`);
    options[key] = separator < 0 ? part : part.slice(separator + 1);
    budget.checkCpu();
    yield;
  }
  const sampleRate = Math.round(yield* parseFilterExpressionSteps(options.sample_rate!, "aevalsrc", {}));
  const frameSize = Math.round(yield* parseFilterExpressionSteps(options.nb_samples!, "aevalsrc", {}));
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 1 || sampleRate > 2147483647) throw new Error("aevalsrc: invalid sample rate");
  if (!Number.isSafeInteger(frameSize) || frameSize < 1 || frameSize > 2147483647) throw new Error("aevalsrc: invalid samples per frame");
  const requestedDuration = parseHlsDuration(options.duration!);
  if (!Number.isFinite(requestedDuration) || requestedDuration < -1) throw new Error("aevalsrc: invalid duration");
  // Match the other lavfi sources' finite default when no output duration is given.
  const duration = Math.min(requestedDuration < 0 ? Infinity : requestedDuration,
    durationOverride ?? (requestedDuration < 0 ? 1 : requestedDuration));
  const totalSamples = Math.round(Math.round(duration * 1e6) * sampleRate / 1e6);
  if (!Number.isSafeInteger(totalSamples) || totalSamples < 0) throw new Error("aevalsrc: invalid duration");
  const expressions: FilterExpression[] = [];
  for (const expression of options.exprs!.split("|")) {
    if (!expression.trim() || expressions.length >= 64) throw new Error("aevalsrc: invalid expressions");
    expressions.push(yield* compileFilterExpressionSteps(expression, "aevalsrc"));
  }
  const layout = options.channel_layout || (expressions.length <= 8 ? `${expressions.length}c` : `${expressions.length}C`);
  const names = parseAudioChannelLayout(layout);
  const channels = parseAudioChannelCount(layout) ?? names.length;
  const channelMask = parseAudioChannelCount(layout) === undefined
    ? names.reduce((mask, name) => mask + (audioSpeakerMasks[name] ?? NaN), 0) : 0;
  if (channels < expressions.length || channels > 64 || !Number.isFinite(channelMask) || new Set(names).size !== names.length) {
    throw new Error("aevalsrc: invalid channel layout or too many expressions");
  }
  budget.checkDuration(totalSamples / sampleRate);
  budget.checkSamples(Math.ceil(totalSamples / frameSize));
  budget.checkStreams(1);
  budget.checkCpu();
  const outputBytes = totalSamples * channels * 16 + Math.ceil(totalSamples / frameSize) * 96;
  const registerBytes = channels * 10 * Float64Array.BYTES_PER_ELEMENT;
  const randomStates = Array.from({ length: channels }, () => new Array<BigUint64Array>(10));
  let retained = false;
  try {
    budget.allocateMemory(outputBytes + registerBytes);
    const channelData = Array.from({ length: channels }, () => new Float64Array(totalSamples));
    const registers = Array.from({ length: channels }, () => new Float64Array(10));
    const variables = { n: 0, t: 0, s: sampleRate };
    const samples: MediaTrack["samples"][number][] = [];
    let work = 0;
    for (let start = 0; start < totalSamples; start += frameSize) {
      budget.checkCpu();
      yield;
      const count = Math.min(frameSize, totalSamples - start);
      const data = new Uint8Array(count * channels * 8);
      const packet = new DataView(data.buffer);
      for (let offset = 0; offset < count; offset++) {
        variables.n = start + offset;
        variables.t = variables.n / sampleRate;
        for (let channel = 0; channel < channels; channel++) {
          if (++work % 1024 === 0) { budget.checkCpu(); yield; }
          const value = yield* parseFilterExpressionSteps(expressions[Math.min(channel, expressions.length - 1)]!, "aevalsrc", variables,
            undefined, registers[channel], randomStates[channel], undefined, undefined, undefined, budget);
          channelData[channel]![variables.n] = value;
          packet.setFloat64((offset * channels + channel) * 8, value, true);
        }
      }
      samples.push({ data, size: data.length, pts: start, dts: start, cts: 0,
        duration: count, isKeyframe: true, sampleDescriptionIndex: 1 });
    }
    retained = true;
    return {
      containerFormat: "lavfi", timescale: sampleRate, duration: totalSamples,
      durationSeconds: totalSamples / sampleRate, metadata: {},
      tracks: [{ id: 1, type: "audio", handlerType: "soun", language: "und", enabled: true,
        timescale: sampleRate, duration: totalSamples, samples,
        codecDescriptions: [{ formatFourCC: "fl64", codecName: "pcm_f64le", sampleRate,
          channels, channelLayout: layout, bitsPerSample: 64 }],
        decodedAudio: { sampleRate, channels, channelData, channelMask } }]
    };
  } finally {
    budget.releaseMemory(registerBytes + (retained ? 0 : outputBytes));
    for (const states of randomStates) {
      for (const state of states) if (state) budget.releaseMemory(state.byteLength);
    }
  }
}
