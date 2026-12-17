import { readFormat, writeFormat } from "./formats.js";
import { synthAudio } from "./synth.js";
import { statAudio, statsAudio } from "./statistics.js";
import { tempoAudio } from "./tempo.js";
import { reverbAudio } from "./reverb.js";
import { compandAudio, silenceAudio } from "./dynamics.js";
import { rateAudio } from "./rate.js";
import { numeric, seconds, frequency } from "./parameters.js";
export { numeric } from "./parameters.js";
import { filterAudio } from "./filter.js";
import { trimAudio, remixMatrix } from "./selection.js";
import {
  encodeWav,
  trim,
  pad,
  concat,
  normalize,
  remix,
  type PcmAudio,
  type WavOptions
} from "@poe-code/audio-ast";
export interface FormatOptions {
  rate?: number;
  channels?: number;
  bits?: number;
  encoding?: string;
  type?: string;
  endian?: "le" | "be";
}
export const effects = new Set([
  "equalizer",
  "highpass",
  "lowpass",
  "tempo",
  "pitch",
  "silence",
  "reverb",
  "compand",
  "trim",
  "pad",
  "norm",
  "gain",
  "rate",
  "channels",
  "remix",
  "fade",
  "reverse",
  "stat",
  "stats",
  "synth"
]);
export function processAudio(
  inputs: Uint8Array[],
  args: readonly string[],
  output: FormatOptions,
  limits: { maxSamples: number; maxWorkSamples?: number },
  inputOptions: FormatOptions[] = []
): { bytes: Uint8Array; stderr: string } {
  const bound = (frames: number, channels: number) => {
    if (
      !Number.isSafeInteger(frames) ||
      frames < 0 ||
      !Number.isSafeInteger(channels) ||
      channels < 1 ||
      channels > 64 ||
      frames * channels > limits.maxSamples
    )
      throw new Error("Audio sample limit exceeded");
  };
  let work = 0;
  const charge = (samples: number) => {
    work += samples;
    if (!Number.isSafeInteger(work) || work > (limits.maxWorkSamples ?? 128 * 1024 * 1024))
      throw new Error("Audio work limit exceeded");
  };
  let total = 0;
  let firstInput: ReturnType<typeof readFormat> | undefined;
  const buffers = inputs.map((data, index) => {
    const input = readFormat(data, inputOptions[index] ?? {}, limits.maxSamples - total, charge);
    if (index === 0) firstInput = input;
    total += input.pcm.channels[0]!.length * input.pcm.channels.length;
    bound(total, 1);
    return input.pcm;
  });
  let pcm: PcmAudio = buffers.length
    ? concat(buffers)
    : {
        sampleRate: output.rate ?? 48000,
        channels: Array.from({ length: output.channels ?? 1 }, () => new Float64Array(0))
      };
  let stderr = "";
  let defaultChannels: number | undefined;
  const frames = () => pcm.channels[0]!.length;
  const time = (v: string | undefined) => {
    const n = seconds(v, pcm.sampleRate);
    if (n < 0) throw new Error("Negative time");
    return n;
  };
  const check = (length = frames(), channels = pcm.channels.length) => bound(length, channels);
  check();
  for (let i = 0; i < args.length; i++) {
    charge(Math.max(1, frames() * pcm.channels.length));
    const effect = args[i]!;
    const next = () => args[++i];
    const optional = () => i + 1 < args.length && !effects.has(args[i + 1]!);
    const effectArgs = () => {
      const values: string[] = [];
      while (optional()) values.push(next()!);
      return values;
    };
    if (["equalizer", "highpass", "lowpass"].includes(effect)) {
      charge(frames() * pcm.channels.length * 5);
      pcm = filterAudio(pcm, effect, effectArgs());
    } else if (effect === "tempo" || effect === "pitch") {
      const originalRate = pcm.sampleRate;
      pcm = tempoAudio(pcm, effect, effectArgs(), check, charge);
      if (effect === "pitch") pcm = rateAudio(pcm, originalRate, "h", check, charge);
    } else if (effect === "reverb") {
      defaultChannels ??= pcm.channels.length;
      pcm = reverbAudio(pcm, effectArgs(), check, charge);
    } else if (effect === "compand") {
      pcm = compandAudio(pcm, effectArgs(), check, charge);
    } else if (effect === "silence") {
      pcm = silenceAudio(pcm, effectArgs(), check);
    } else if (effect === "trim") {
      pcm = trimAudio(pcm, effectArgs());
    } else if (effect === "pad") {
      const lead = time(next()),
        trail = optional() ? time(next()) : 0;
      check(frames() + Math.round((lead + trail) * pcm.sampleRate));
      pcm = pad(pcm, lead, trail);
    } else if (effect === "norm" || effect === "gain") {
      const normalized = effect === "norm" || args[i + 1] === "-n";
      if (effect === "gain" && normalized) next();
      const db = optional() ? numeric(next(), "gain") : 0;
      const gain = 10 ** (db / 20);
      if (!Number.isFinite(gain)) throw new Error("Gain is out of range");
      pcm = normalized
        ? normalize(pcm, db)
        : { ...pcm, channels: pcm.channels.map((ch) => ch.map((value) => value * gain)) };
    } else if (effect === "rate") {
      const quality = args[i + 1]?.startsWith("-") ? next()!.slice(1) : undefined;
      if (quality !== undefined && !["q", "l", "m", "h", "v"].includes(quality))
        throw new Error("Invalid rate quality");
      const rate = frequency(next());
      pcm = rateAudio(pcm, rate, quality ?? "h", check, charge);
    } else if (effect === "channels") {
      const count = numeric(next(), "channels");
      check(frames(), count);
      pcm = remix(pcm, count);
      defaultChannels = count;
    } else if (effect === "remix") {
      const matrix = remixMatrix(pcm.channels.length, effectArgs());
      charge(frames() * matrix.length * pcm.channels.length);
      check(frames(), matrix.length);
      pcm = remix(pcm, matrix.length, matrix);
      defaultChannels = matrix.length;
    } else if (effect === "reverse")
      pcm = { ...pcm, channels: pcm.channels.map((ch) => ch.slice().reverse()) };
    else if (effect === "fade") {
      let shape = "l";
      if (["q", "h", "t", "l", "p"].includes(args[i + 1] ?? "")) shape = next()!;
      const fadeIn = time(next());
      const hasStop = optional();
      const stop = hasStop ? time(next()) : frames() / pcm.sampleRate;
      const fadeOut = optional() ? time(next()) : hasStop ? fadeIn : 0;
      if (stop > 0) {
        check(Math.round(stop * pcm.sampleRate));
        pcm =
          stop < frames() / pcm.sampleRate
            ? trim(pcm, 0, stop)
            : pad(pcm, 0, stop - frames() / pcm.sampleRate);
      }
      const lead = Math.round(fadeIn * pcm.sampleRate),
        trail = Math.round(fadeOut * pcm.sampleRate),
        length = frames();
      const curve = (v: number) =>
        shape === "q"
          ? Math.sin((v * Math.PI) / 2)
          : shape === "h"
            ? (1 - Math.cos(v * Math.PI)) / 2
            : shape === "p"
              ? 1 - (1 - v) ** 2
              : shape === "l"
                ? 10 ** (5 * (v - 1))
                : v;
      pcm = {
        ...pcm,
        channels: pcm.channels.map((ch) =>
          ch.map(
            (value, index) =>
              value *
              curve(Math.min(1, lead ? index / lead : 1)) *
              curve(Math.min(1, trail ? (length - index) / trail : 1))
          )
        )
      };
    } else if (effect === "synth") {
      pcm = synthAudio(
        pcm,
        effectArgs(),
        !buffers.length && frames() === 0 && output.channels === undefined,
        check,
        charge
      );
    } else if (effect === "stat" || effect === "stats") {
      charge(frames() * pcm.channels.length * (effect === "stats" ? 2 : 1));
      const options = effectArgs();
      stderr +=
        effect === "stat"
          ? statAudio(pcm, options, firstInput?.bits === 8)
          : statsAudio(pcm, options);
    } else throw new Error(`Unsupported effect ${effect}`);
    check();
    charge(frames() * pcm.channels.length);
    let clipped = 0;
    for (const channel of pcm.channels)
      for (let frame = 0; frame < channel.length; frame++) {
        const value = channel[frame]!;
        if (!Number.isFinite(value)) throw new Error("Non-finite audio sample");
        if (value < -1 || value > 1) {
          clipped++;
          channel[frame] = Math.max(-1, Math.min(1 - 2 ** -31, value));
        }
      }
    if (clipped)
      stderr += `sox WARN ${effect}: ${effect} clipped ${clipped} samples; decrease volume?\n`;
  }
  if (output.rate !== undefined && output.rate !== pcm.sampleRate) {
    pcm = rateAudio(pcm, output.rate, "h", check, charge);
  }
  const finalChannels = output.channels ?? defaultChannels;
  if (finalChannels !== undefined && finalChannels !== pcm.channels.length) {
    check(frames(), finalChannels);
    pcm = remix(pcm, finalChannels);
  }
  const floating =
    output.encoding === "floating-point" ||
    (output.encoding === undefined &&
      firstInput?.floating === true &&
      (output.bits === undefined || output.bits === 32 || output.bits === 64));
  const inputBits = firstInput?.bits;
  const canInheritBits =
    inputBits !== undefined &&
    (floating
      ? inputBits === 32 || inputBits === 64
      : output.encoding === "unsigned-integer"
        ? inputBits === 8
        : inputBits !== 64 &&
          !(
            (output.type === undefined || output.type === "wav") &&
            output.encoding === "signed-integer" &&
            inputBits === 8
          ));
  const bits =
    output.bits ??
    (canInheritBits ? inputBits : floating ? 32 : output.encoding === "unsigned-integer" ? 8 : 16);
  if (
    ![8, 16, 24, 32, 64].includes(bits) ||
    (floating && bits !== 32 && bits !== 64) ||
    (!floating && bits === 64)
  )
    throw new Error("Unsupported WAV precision");
  if (
    output.encoding &&
    ![
      "signed-integer",
      "unsigned-integer",
      "floating-point",
      "mu-law",
      "a-law",
      "ima-adpcm",
      "ms-adpcm"
    ].includes(output.encoding)
  )
    throw new Error("Unsupported encoding");
  if (
    (output.type === undefined || output.type === "wav") &&
    ((output.encoding === "unsigned-integer" && bits !== 8) ||
      (output.encoding === "signed-integer" && bits === 8))
  )
    throw new Error("WAV uses unsigned 8-bit and signed 16/24/32-bit PCM");
  return {
    bytes:
      (output.type && output.type !== "wav") ||
      ["mu-law", "a-law", "ima-adpcm", "ms-adpcm"].includes(output.encoding ?? "")
        ? writeFormat(pcm, output, firstInput?.tags ?? {}, bits, floating)
        : encodeWav(pcm, {
            bitsPerSample: bits as WavOptions["bitsPerSample"] & number,
            float: floating,
            ...(firstInput && { tags: firstInput.tags })
          }),
    stderr
  };
}
