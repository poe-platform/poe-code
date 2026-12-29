import { AudioMemory } from "./memory.js";
import { bendAudio } from "./bend.js";
import { spectrogram } from "./spectrogram.js";
import { chorusAudio } from "./chorus.js";
import { sincAudio } from "./sinc.js";
import { reduceNoise } from "./noisered.js";
import { noiseProfile } from "./noiseprof.js";
import { flangerAudio } from "./flanger.js";
import { echosAudio } from "./echos.js";
import { copyPcm16Wav, readFormat, reversePcm8, writeFormat } from "./formats.js";
import { wavToRifx } from "./rifx.js";
import { extendPcmWav } from "./wav-extensible.js";
import { combineAudio, type CombineMode } from "./combine.js";
import { synthAudio } from "./synth.js";
import { statAudio, statsAudio } from "./statistics.js";
import { tempoAudio } from "./tempo.js";
import { spliceAudio } from "./splice.js";
import { phaserAudio } from "./phaser.js";
import { reverbAudio } from "./reverb.js";
import { compandAudio, silenceAudio } from "./dynamics.js";
import { mcompandAudio } from "./mcompand.js";
import { rateAudio, rateOptions } from "./rate.js";
import { effects, numeric, seconds } from "./parameters.js";
import { earwaxAudio } from "./earwax.js";
import { filterAudio, plotFilter } from "./filter.js";
import { firAudio, hilbertAudio } from "./fir.js";
import { loudnessAudio } from "./loudness.js";
import { vadAudio } from "./vad.js";
import { trimAudio, padAudio, remixMatrix } from "./selection.js";
import {
  encodeWav,
  trim,
  pad,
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
  volume?: number;
  ignoreLength?: boolean;
  reverseNibbles?: boolean;
  reverseBits?: boolean;
  comment?: string;
}
export interface ProcessingOptions {
  plot?: "off" | "gnuplot";
  memory?: AudioMemory;
  progress?: boolean;
  warnings?: boolean;
  noiseProfiles?: Map<string, Uint8Array>;
  firFiles?: Map<string, Uint8Array>;
  signal?: AbortSignal;
  checkBudget?: () => void;
  combine?: CombineMode;
  noClobber?: boolean;
  guard?: boolean;
  norm?: number;
  repeatable?: boolean;
  replayGain?: "off" | "track" | "album";
}
export function processAudio(...args: Parameters<typeof processAudioSteps>) {
  const steps = processAudioSteps(...args);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

export async function processAudioCooperatively(...args: Parameters<typeof processAudioSteps>) {
  const steps = processAudioSteps(...args);
  let deadline = performance.now() + 4;
  let step = steps.next();
  while (!step.done) {
    if (performance.now() >= deadline) {
      // A task boundary lets timer-driven aborts run; a resolved promise does not.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      deadline = performance.now() + 4;
    }
    step = steps.next();
  }
  return step.value;
}

function* processAudioSteps(
  inputs: Uint8Array[],
  args: readonly string[],
  output: FormatOptions,
  limits: {
    maxSamples: number;
    maxWorkSamples?: number;
    maxFiles?: number;
    maxOutputBytes?: number;
  },
  inputOptions: (FormatOptions & { name?: string })[] = [],
  options: ProcessingOptions = {}
): Generator<void, { outputs: Uint8Array[]; outputClips: number[]; profiles: { name: string; bytes: Uint8Array }[]; stdout?: Uint8Array; stderr: string; exitCode: number }> {
  const memory = options.memory ?? new AudioMemory();
  const warnings = options.warnings !== false;
  const keep: ArrayBufferView[] = [];
  const bound = (frames: number, channels: number) => {
    if (
      !Number.isSafeInteger(frames) ||
      frames < 0 ||
      !Number.isSafeInteger(channels) ||
      channels < 1 ||
      channels > 64 ||
      !Number.isSafeInteger(frames * channels) ||
      frames * channels > limits.maxSamples
    )
      throw new Error("Audio sample limit exceeded");
  };
  let work = 0;
  const charge = (samples: number) => {
    options.signal?.throwIfAborted();
    options.checkBudget?.();
    work += samples;
    if (!Number.isSafeInteger(work) || work > (limits.maxWorkSamples ?? 128 * 1024 * 1024))
      throw new Error("Audio work limit exceeded");
  };
  // An untouched PCM16 signal already has the exact signed little-endian raw
  // representation. Keep every transformation and diagnostic on the DSP path.
  const input = inputOptions[0] ?? {};
  if (inputs.length === 1 && args.length === 0 && output.type === "raw" &&
      [input, output].every(format => format.rate === undefined && format.channels === undefined &&
        format.bits === undefined && format.encoding === undefined && format.endian === undefined &&
        format.volume === undefined && !format.reverseBits && !format.reverseNibbles) &&
      !options.progress && !options.guard && options.norm === undefined &&
      (options.replayGain === undefined || options.replayGain === "off") &&
      (options.combine === undefined || options.combine === "concatenate")) {
    charge(0);
    const bytes = copyPcm16Wav(inputs[0]!, input, limits.maxSamples,
      limits.maxOutputBytes ?? 32 * 1024 * 1024, charge, memory);
    if (bytes !== undefined) {
      if ((limits.maxFiles ?? 64) < 1) throw new Error("Output file limit exceeded");
      return { outputs: [bytes], outputClips: [0], profiles: [], stderr: "", exitCode: 0 };
    }
  }
  const mode = options.combine ?? "concatenate";
  const automaticVolume = inputOptions.some((input) => input.volume !== undefined)
    ? 1
    : mode === "mix"
      ? 1 / inputs.length
      : mode === "mix-power"
        ? 1 / Math.sqrt(inputs.length)
        : 1;
  let stderr = "";
  let balancingWarnings = "";
  const profiles: { name: string; bytes: Uint8Array }[] = [];
  const outputClips: number[] = [];
  let outputBytes = 0;
  const clip = (pcm: PcmAudio, effect?: string, outputIndex?: number) => {
    charge(pcm.channels[0]!.length * pcm.channels.length);
    let clipped = 0;
    for (const channel of pcm.channels)
      for (let frame = 0; frame < channel.length; frame++) {
        if (frame % 4096 === 0) charge(0);
        let value = channel[frame]!;
        if (!Number.isFinite(value)) throw new Error("Non-finite audio sample");
        if (effect === "gain" || effect === "norm" || effect === "rate") {
          // SoX gain and rate emissions round to signed 32-bit precision, with
          // half samples away from zero. Resampler stages retain full precision.
          const sample = value * 2 ** 31;
          value = Math.trunc(sample + Math.sign(sample) * .5) / 2 ** 31;
          channel[frame] = value;
        }
        if (value < -1 || value >= 1) {
          clipped++;
          channel[frame] = Math.max(-1, Math.min(1 - 2 ** -31, value));
        }
        if (outputIndex !== undefined && channel[frame]! >= outputClipThreshold)
          outputClips[outputIndex] = outputClips[outputIndex]! + 1;
      }
    // Native overdrive saturates with a dummy clip counter and reports no effect clips.
    if (clipped && effect && effect !== "overdrive" && warnings) {
      memory.reserve(512);
      stderr += `sox WARN ${effect}: ${effect} clipped ${clipped} samples; decrease volume?\n`;
    }
    return clipped;
  };
  let inputPrecision = ["mix", "mix-power", "multiply"].includes(mode) ? 32 : 0;
  let total = 0;
  let firstInput: ReturnType<typeof readFormat> | undefined;
  const buffers = inputs.map((data, index) => {
    if (inputOptions[index]?.reverseBits) throw new Error("-X is supported only for PCM WAV output");
    if (inputOptions[index]?.reverseNibbles) throw new Error("-N is supported only for PCM WAV output");
    const input = readFormat(data, inputOptions[index] ?? {}, limits.maxSamples - total, charge, memory);
    if (index === 0) firstInput = input;
    inputPrecision = Math.max(inputPrecision, Math.min(32, input.bits ?? 32));
    total += input.pcm.channels[0]!.length * input.pcm.channels.length;
    bound(total, 1);
    const pcm = input.pcm;
    if (options.progress) {
      memory.reserve(512);
      stderr += `Input ${index + 1}\nChannels       : ${pcm.channels.length}\nSample Rate    : ${pcm.sampleRate}\n\n`;
    }
    let volume = inputOptions[index]?.volume ?? automaticVolume;
    if (options.replayGain === "track" || options.replayGain === "album") {
      let track: number | undefined, album: number | undefined;
      for (const [key, value] of Object.entries(input.tags)) {
        charge(key.length + value.length);
        const name = key.toLowerCase();
        if (name !== "replaygain_track_gain" && name !== "replaygain_album_gain") continue;
        const gain = Number.parseFloat(value);
        if (!Number.isFinite(gain)) continue;
        if (name === "replaygain_track_gain") track = gain;
        else album = gain;
      }
      const gain = options.replayGain === "album" ? album ?? track : track ?? album;
      volume *= 10 ** ((gain ?? 0) / 20);
    }
    if (volume !== 1) {
      inputPrecision = 32;
      charge(pcm.channels[0]!.length * pcm.channels.length);
      for (const channel of pcm.channels)
        for (let frame = 0; frame < channel.length; frame++) {
          if (frame % 4096 === 0) charge(0);
          // SoX balance_input rounds each scaled input to PCM32 before combining,
          // including signed half samples away from zero.
          const sample = channel[frame]! * volume * 2 ** 31;
          channel[frame] = Math.trunc(sample + Math.sign(sample) * .5) / 2 ** 31;
        }
      const clipped = clip(pcm);
      if (clipped && warnings) {
        const name = inputOptions[index]?.name ?? "-";
        memory.reserve(512 + name.length * 2);
        balancingWarnings += `sox WARN sox: \`${name}' balancing clipped ${clipped} samples; decrease volume?\n`;
      }
    }
    return pcm;
  });
  const rateMismatch = mode !== "concatenate" && mode !== "sequence" &&
    buffers.some((input) => input.sampleRate !== buffers[0]!.sampleRate);
  // SoX reports the rate failure before the channel warning, then stops.
  if (rateMismatch)
    stderr += "sox FAIL sox: Input files must have the same sample-rate\n";
  if (
    warnings &&
    ["mix", "mix-power", "multiply"].includes(mode) &&
    buffers.some((input) => input.channels.length !== buffers[0]!.channels.length)
  )
    stderr += "sox WARN sox: Input files don't have the same # channels\n";
  if (rateMismatch) return { outputs: [], outputClips, profiles, stderr, exitCode: 1 };
  const { streams, clipped } = buffers.length
    ? combineAudio(buffers, mode, bound, charge, memory)
    : {
        streams: [{
          sampleRate: output.rate ?? 48000,
          channels: Array.from({ length: output.channels ?? 1 }, () => new Float64Array(0))
        }],
        clipped: 0
      };
  if (clipped && warnings) {
    memory.reserve(512);
    stderr += `sox WARN sox: mix-combining clipped ${clipped} samples; decrease volume?\n`;
  }
  stderr += balancingWarnings;
  for (const pcm of [...buffers, ...streams]) keep.push(...pcm.channels);
  for (const stream of streams) clip(stream, "sox");
  const floating =
    output.encoding === "floating-point" ||
    (output.encoding === undefined &&
      firstInput?.floating === true &&
      (output.bits === undefined || output.bits === 32 || output.bits === 64));
  const inputBits = firstInput ? firstInput.bits : 32;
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
  const wav =
    (output.type === undefined || output.type === "wav") &&
    !["mu-law", "a-law", "ima-adpcm", "ms-adpcm"].includes(output.encoding ?? "");
  // Signed PCM narrowing (and WAV's offset-binary PCM8) rounds the positive
  // half step beyond the largest integer. Negative full scale stays in range.
  const outputClipThreshold = !floating && bits < 32 &&
    (wav || (["raw", "aiff", "aif", "aifc"].includes(output.type ?? "") &&
      (output.encoding === undefined || output.encoding === "signed-integer")))
    ? 1 - 2 ** -bits : Infinity;
  const reversible = ["wav", "raw", "au", "snd", "aiff", "aif", "aifc"].includes(output.type ?? "wav") &&
    (output.encoding === undefined || ["signed-integer", "unsigned-integer", "floating-point"].includes(output.encoding));
  if (!reversible && (output.reverseBits || output.reverseNibbles))
    throw new Error("-X/-N output reversal requires PCM WAV, raw, AU or AIFF");
  // Preserve existing WAV metadata, but do not turn other formats' annotations
  // into WAV INFO fields. SoX also omits explicit output comments for WAV.
  const tags = output.comment === undefined &&
    ((output.type ?? "wav") !== "wav" || firstInput?.format === "wav")
    ? firstInput?.tags ?? {}
    : {};
  // ReplayGain comments are not RIFF INFO fields.
  if (wav) for (const key of Object.keys(tags)) {
    charge(key.length);
    if (key.toLowerCase().startsWith("replaygain_")) delete tags[key];
  }
  const tagValues = Object.values(tags);
  // RIFF/WAVE, fmt, data headers, and the floating-point fact chunk.
  let wavHeaderBytes = 44 + (floating ? 12 : 0);
  if (wav && tagValues.length) {
    wavHeaderBytes += 12; // LIST/INFO header
    for (const value of tagValues) {
      let bytes = 1; // NUL terminator
      for (const character of value) {
        const point = character.codePointAt(0)!;
        bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
      }
      wavHeaderBytes += 8 + bytes + (bytes % 2);
    }
  }
  const checkWavOutput = (samples: number, channels: number, usedBytes: number) => {
    if (!wav) return;
    const payloadBytes = samples * (bits / 8);
    const extensionBytes = !floating && (channels > 2 || bits > 16) ? 36 : 0;
    const size = wavHeaderBytes + extensionBytes + payloadBytes + (payloadBytes % 2);
    if (!Number.isSafeInteger(size) || size > (limits.maxOutputBytes ?? 32 * 1024 * 1024) - usedBytes)
      throw new Error("Output byte limit exceeded");
    return size;
  };
  const rendered: PcmAudio[] = [];
  let parts: PcmAudio[] = [];
  let ditherSeed: number | undefined;
  const runChain = function* (source: PcmAudio, args: readonly string[], trimLengths: number[]) {
    let pcm = source;
    let precision = options.guard || options.norm !== undefined ? 32 : inputPrecision;
    let consumed = source.channels[0]!.length;
    let stopped = false;
    let draining = false;
    let defaultChannels: number | undefined;
    let defaultRate: number | undefined;
    const frames = () => pcm.channels[0]!.length;
    const time = (v: string | undefined) => {
      const n = seconds(v, pcm.sampleRate);
      if (n < 0) throw new Error("Negative time");
      return n;
    };
    const check = (length = frames(), channels = pcm.channels.length) => bound(length, channels);
    const channels = (count: number) => {
      check(frames(), count);
      const inputs = pcm.channels.length;
      charge(frames() * count * inputs);
      // SoX channels_start averages interleaved inputs when reducing channels
      // and repeats input channels cyclically when expanding them.
      const matrix = Array.from({ length: count }, (_, out) =>
        pcm.channels.map((_, input) =>
          count < inputs
            ? input % count === out
              ? 1 / Math.ceil((inputs - out) / count)
              : 0
            : input === out % inputs
              ? 1
              : 0
        )
      );
      pcm = memory.allocate(frames() * count * 8, () => remix(pcm, count, matrix));
    };
    check();
    for (let i = 0; i < args.length; i++) {
      if (args[i] !== "trim" && args[i] !== "fade")
        charge(Math.max(1, frames() * pcm.channels.length));
      const firstEffect = i === 0;
      const effect = args[i]!;
      if (effect === "stat" || effect === "stats") memory.reserve(4096 + pcm.channels.length * 2048);
      else memory.reserve(512);
      // Sample selection and the supported identity effects retain precision.
      // Other DSP conservatively uses SoX's 32-bit internal sample precision.
      if (!["dither", "trim", "pad", "delay", "repeat", "reverse", "swap", "stat", "stats",
        "bend", "splice", "stretch", "loudness", "speed", "downsample", "upsample"].includes(effect)) precision = 32;
      const next = () => args[++i];
      const optional = () => i + 1 < args.length && !effects.has(args[i + 1]!);
      const effectArgs = () => {
        const values: string[] = [];
        while (optional()) values.push(next()!);
        return values;
      };
      if (["deemph", "riaa", "treble", "bass", "band", "bandpass", "allpass", "bandreject", "biquad", "equalizer", "highpass", "lowpass"].includes(effect)) {
        if (options.plot === "gnuplot") {
          charge(64);
          // Fixed report, numeric fields only: bound scratch before formatting.
          memory.reserve(4096);
          const text = plotFilter(pcm.sampleRate, effect, effectArgs());
          if (text.length > (limits.maxOutputBytes ?? 32 * 1024 * 1024))
            throw new Error("Output byte limit exceeded");
          charge(text.length);
          return { plot: memory.allocate(text.length, () => new TextEncoder().encode(text)) };
        }
        charge(frames() * pcm.channels.length * 5);
        pcm = memory.allocate(frames() * pcm.channels.length * 8, () => filterAudio(pcm, effect, effectArgs(), charge));
      } else if (effect === "dither") {
        if (effectArgs().length) throw new Error("dither takes no arguments");
        if (!wav) throw new Error("dither supports only PCM WAV output");
        // SoX skips dither when the signal already fits the output precision.
        if (!floating && bits <= 24 && precision > bits) {
          if (![8, 16, 24].includes(bits)) throw new Error("Unsupported WAV precision");
          checkWavOutput(frames() * pcm.channels.length, pcm.channels.length, 0);
          ditherSeed ??= options.repeatable ? 0 : Math.floor(Math.random() * 2 ** 32);
          const scale = 2 ** (bits - 1);
          let clipped = 0;
          pcm = { ...pcm, channels: pcm.channels.map((channel, index) => {
            // SoX's ranqd1 recurrence seeds each channel separately. Arithmetic
            // shifts give two signed half-LSB draws: plain triangular dither.
            ditherSeed = (Math.imul(1664525, ditherSeed!) + 1013904223) | 0;
            let state = (ditherSeed + index) | 0;
            return memory.allocate(channel.byteLength, () => channel.map((sample, frame) => {
              if (frame % 4096 === 0) charge(0);
              state = (Math.imul(1664525, state) + 1013904223) | 0;
              const first = state >> bits;
              state = (Math.imul(1664525, state) + 1013904223) | 0;
              const value = (Math.trunc(sample * 2 ** 31) + first + (state >> bits)) / 2 ** (32 - bits);
              const quantized = Math.trunc(value + Math.sign(value) * .5);
              if (quantized <= -scale || quantized >= scale) clipped++;
              return Math.max(-scale, Math.min(scale - 1, quantized)) / scale;
            }));
          }) };
          precision = bits;
          if (clipped && warnings) {
            memory.reserve(512);
            stderr += `sox WARN dither: dither clipped ${clipped} samples; decrease volume?\n`;
          }
        }
      } else if (effect === "hilbert") {
        checkWavOutput(frames() * pcm.channels.length, pcm.channels.length, 0);
        pcm = hilbertAudio(pcm, effectArgs(), bound, charge, options.signal, memory);
      } else if (effect === "sinc") {
        checkWavOutput(frames() * pcm.channels.length, pcm.channels.length, 0);
        pcm = sincAudio(pcm, effectArgs(), bound, charge, options.signal, memory);
      } else if (effect === "fir") {
        checkWavOutput(frames() * pcm.channels.length, pcm.channels.length, 0);
        const values = effectArgs();
        pcm = firAudio(pcm, values.length < 2 ? options.firFiles?.get(values[0] ?? "-") ?? values : values,
          bound, charge, options.signal, memory);
      } else if (effect === "noisered") {
        const values = effectArgs();
        if (values.length > 2) throw new Error("Invalid noisered arguments");
        const amount = numeric(values[1] ?? ".5", "noisered amount");
        if (amount < 0 || amount > 1) throw new Error("Invalid noisered amount");
        const profile = options.noiseProfiles?.get(values[0] ?? "-");
        if (!profile) throw new Error("Missing noisered profile");
        checkWavOutput(Math.max(0, frames() - 1024) * pcm.channels.length, pcm.channels.length, outputBytes);
        pcm = reduceNoise(pcm, profile, amount, bound, charge, options.signal, memory);
      } else if (effect === "spectrogram") {
        if (profiles.length >= (limits.maxFiles ?? 64)) throw new Error("Output file limit exceeded");
        const image = spectrogram(pcm, effectArgs(), bound, charge,
          (limits.maxOutputBytes ?? 32 * 1024 * 1024) - outputBytes, options.signal, memory);
        outputBytes += image.bytes.length;
        profiles.push(image);
      } else if (effect === "noiseprof") {
        const values = effectArgs();
        if (values.length > 1) throw new Error("noiseprof accepts at most one profile filename");
        if (profiles.length >= (limits.maxFiles ?? 64)) throw new Error("Output file limit exceeded");
        const bytes = noiseProfile(pcm, bound, charge,
          (limits.maxOutputBytes ?? 32 * 1024 * 1024) - outputBytes, options.signal, memory);
        outputBytes += bytes.length;
        profiles.push({ name: values[0] ?? "-", bytes });
      } else if (effect === "loudness") {
        checkWavOutput(frames() * pcm.channels.length, pcm.channels.length, 0);
        pcm = loudnessAudio(pcm, effectArgs(), bound, charge, options.signal, memory);
      } else if (effect === "splice") {
        const values = effectArgs();
        if (values.length) precision = 32;
        pcm = spliceAudio(pcm, values, check, charge, samples =>
          checkWavOutput(samples, pcm.channels.length, 0), memory);
      } else if (effect === "earwax") {
        if (effectArgs().length) throw new Error("earwax takes no arguments");
        checkWavOutput(frames() * pcm.channels.length, pcm.channels.length, 0);
        pcm = earwaxAudio(pcm, bound, charge, options.signal, memory);
      } else if (effect === "bend") {
        const unapplied = bendAudio(pcm, effectArgs(), check, charge, memory);
        if (unapplied && warnings) stderr += `sox WARN bend: Input audio too short; bends not applied: ${unapplied}\n`;
      } else if (effect === "stretch") {
        const values = effectArgs();
        const factor = numeric(values[0] ?? "1", "stretch factor");
        if (values.length > 1 || factor !== 1)
          throw new Error("stretch supports only factor 1 without window options");
        // SoX 14.4.2 returns SOX_EFF_NULL before allocating any stretch windows.
      } else if (effect === "tempo" || effect === "pitch") {
        const originalRate = pcm.sampleRate;
        pcm = tempoAudio(pcm, effect, effectArgs(), check, charge, (samples) => {
          // Pitch resamples the intermediate tempo buffer back to its duration.
          if (effect === "tempo") checkWavOutput(samples, pcm.channels.length, 0);
        }, memory);
        if (effect === "pitch") pcm = rateAudio(pcm, { rate: originalRate }, check, charge, 0, memory);
      } else if (effect === "phaser") {
        pcm = phaserAudio(pcm, effectArgs(), check, charge, options.signal, memory);
      } else if (effect === "flanger") {
        checkWavOutput(frames() * pcm.channels.length, pcm.channels.length, 0);
        pcm = flangerAudio(pcm, effectArgs(), bound, charge, options.signal, memory);
      } else if (effect === "reverb") {
        defaultChannels ??= pcm.channels.length;
        checkWavOutput(frames() * (output.channels ?? defaultChannels), output.channels ?? defaultChannels, 0);
        pcm = reverbAudio(pcm, effectArgs(), check, charge, options.signal, memory, (message) => {
          if (options.warnings === false) return;
          memory.reserve(512);
          stderr += `sox WARN reverb: ${message}\n`;
        });
      } else if (effect === "compand" || effect === "mcompand") {
        checkWavOutput(frames() * pcm.channels.length, pcm.channels.length, 0);
        pcm = (effect === "mcompand" ? mcompandAudio : compandAudio)(
          pcm, effectArgs(), check, charge, options.signal, memory);
      } else if (effect === "vad") {
        checkWavOutput(0, pcm.channels.length, 0);
        pcm = vadAudio(pcm, effectArgs(), bound, charge, options.signal, memory);
      } else if (effect === "silence") {
        const result = silenceAudio(pcm, effectArgs(), check, charge, options.signal, memory);
        pcm = result.pcm;
        if (firstEffect) consumed = result.consumed;
        stopped ||= result.stopped;
      } else if (effect === "trim") {
        // Restarts retain each trim's original position basis, but consume only remaining input.
        const positionLength = trimLengths[i] ??= frames();
        const result = trimAudio(pcm, effectArgs(), memory, positionLength);
        // A downstream trim can stop while an upstream effect has consumed all
        // input. Run the next chain so restarted pad/remix can emit their tail.
        // Leading trim consumes input directly; exhausted input ends that chain.
        if (!firstEffect && !draining && result.consumed < frames()) stopped = true;
        charge(result.consumed * pcm.channels.length);
        pcm = result.pcm;
        if (firstEffect) consumed = result.consumed;
        if (result.unreached && warnings)
          stderr += `sox WARN trim: Last ${result.unreached} position(s) not reached (audio shorter than expected).\n`;
      } else if (effect === "pad") {
        pcm = padAudio(pcm, effectArgs(), check, charge, memory);
      } else if (effect === "echo") {
        const values = effectArgs();
        if (values.length < 4 || values.length > 16 || values.length % 2)
          throw new Error("echo requires gain-in gain-out and 1 to 7 delay/decay pairs");
        const gainIn = Math.fround(numeric(values[0], "echo gain-in"));
        const gainOut = Math.fround(numeric(values[1], "echo gain-out"));
        if (gainIn < 0 || gainIn > 1 || gainOut < 0 || !Number.isFinite(gainOut))
          throw new Error("Invalid echo gain");
        const taps: { delay: number; decay: number }[] = [];
        for (let tap = 2; tap < values.length; tap += 2) {
          const delay = Math.trunc(Math.fround(numeric(values[tap], "echo delay")) * pcm.sampleRate / 1000);
          const decay = Math.fround(numeric(values[tap + 1], "echo decay"));
          if (!Number.isSafeInteger(delay) || delay < 1 || delay > 50 * 50 * 1024 || decay < 0 || decay > 1)
            throw new Error("Invalid echo delay or decay");
          taps.push({ delay, decay });
        }
        const length = frames() + Math.max(...taps.map((tap) => tap.delay));
        check(length);
        bound(outputSamples + length * pcm.channels.length, 1);
        checkWavOutput(length * pcm.channels.length, pcm.channels.length, 0);
        // Input channels already hold the delay history; no separate delay buffer.
        // Admit tap setup and every dry/tap sample, including the drained tail.
        charge(taps.length + length * pcm.channels.length * (taps.length + 1));
        let clipped = 0;
        pcm = {
          ...pcm,
          channels: pcm.channels.map((channel) => {
            const echoed = memory.allocate(length * 8, () => new Float64Array(length));
            for (let block = 0; block < length; block += 1024) {
              charge(0);
              for (let frame = block; frame < Math.min(length, block + 1024); frame++) {
                let sample = (channel[frame] ?? 0) * gainIn;
                for (const tap of taps) sample += (channel[frame - tap.delay] ?? 0) * tap.decay;
                // SoX 14.4.2 echo flow/drain truncates and clips to signed 24-bit.
                const value = Math.trunc(sample * gainOut * 8388608);
                if (value < -8388608 || value > 8388607) clipped++;
                echoed[frame] = Math.max(-8388608, Math.min(8388607, value)) / 8388608;
              }
            }
            return echoed;
          })
        };
        if (clipped && warnings) stderr += `sox WARN echo: echo clipped ${clipped} samples; decrease volume?\n`;
      } else if (effect === "chorus") {
        const result = chorusAudio(pcm, effectArgs(), bound, charge, (samples) => {
          bound(outputSamples + samples, 1);
          checkWavOutput(samples, pcm.channels.length, 0);
        }, options.signal, memory);
        pcm = result.pcm;
        if (result.clipped && warnings)
          stderr += `sox WARN chorus: chorus clipped ${result.clipped} samples; decrease volume?\n`;
      } else if (effect === "echos") {
        const result = echosAudio(pcm, effectArgs(), (length, count) => {
          check(length, count);
          bound(outputSamples + length * count, 1);
          checkWavOutput(length * count, count, 0);
        }, charge, options.signal, memory);
        pcm = result.pcm;
        if (result.clipped && warnings)
          stderr += `sox WARN echos: echos clipped ${result.clipped} samples; decrease volume?\n`;
      } else if (effect === "repeat") {
        const text = optional() ? next()! : "1";
        const count = numeric(text, "repeat count");
        const digits = text.startsWith("+") ? text.slice(1) : text;
        if (
          !digits.length ||
          [...digits].some((digit) => digit < "0" || digit > "9") ||
          !Number.isSafeInteger(count + 1)
        )
          throw new Error("Invalid repeat count");
        const length = frames() * (count + 1);
        check(length);
        bound(outputSamples + length * pcm.channels.length, 1);
        charge(length * pcm.channels.length);
        checkWavOutput(length * pcm.channels.length, pcm.channels.length, 0);
        if (count > 0 && frames() > 0)
          pcm = {
            ...pcm,
            channels: pcm.channels.map((channel) => {
              const repeated = memory.allocate(length * 8, () => new Float64Array(length));
              for (let offset = 0; offset < length; offset += channel.length)
                repeated.set(channel, offset);
              return repeated;
            })
          };
      } else if (effect === "delay") {
        const positions = effectArgs();
        if (positions.length > pcm.channels.length) throw new Error("Too many delay positions");
        let previous = 0;
        const delays = positions.map((text) => {
          const anchor = text[0]!;
          const value = "+-=".includes(anchor) ? text.slice(1) : text;
          const amount = value.endsWith("s") ? value.slice(0, -1) : value;
          if (!amount || [...amount].some((char) => !"0123456789.:".includes(char)))
            throw new Error("Invalid delay position");
          const samples = value.endsWith("s")
            ? Number(amount)
            : Math.round(seconds(value, pcm.sampleRate) * pcm.sampleRate);
          const delay = anchor === "+" ? previous + samples : anchor === "-" ? Math.max(0, frames() - samples) : samples;
          if (!Number.isSafeInteger(samples) || samples < 0 || !Number.isSafeInteger(delay) || delay < 0)
            throw new Error("Invalid delay position");
          previous = delay;
          return delay;
        });
        const length = frames() + Math.max(0, ...delays);
        check(length);
        bound(outputSamples + length * pcm.channels.length, 1);
        if (length !== frames()) {
          checkWavOutput(length * pcm.channels.length, pcm.channels.length, 0);
          charge(length * pcm.channels.length);
          pcm = {
            ...pcm,
            channels: pcm.channels.map((channel, index) => {
              const delayed = memory.allocate(length * 8, () => new Float64Array(length));
              delayed.set(channel, delays[index] ?? 0);
              return delayed;
            })
          };
        }
      } else if (effect === "dcshift") {
        const values = effectArgs();
        const shift = numeric(values[0], "dcshift");
        if (values.length > 2) throw new Error("dcshift accepts a shift and optional limiter gain");
        const limiter = values.length === 2 ? numeric(values[1], "dcshift limiter gain") : undefined;
        const maximum = 2 ** 31 - 1;
        const threshold = maximum * (1 - (Math.abs(shift) - (limiter ?? 0)));
        let limited = 0;
        // The effect traversal is charged above before allocating these channels.
        pcm = {
          ...pcm,
          channels: pcm.channels.map((channel) => memory.allocate(channel.byteLength, () => channel.map((sample, frame) => {
            if (frame % 4096 === 0) charge(0);
            if (limiter === undefined) return sample + shift;
            if (shift === 0) return sample;
            // SoX's limiter uses int32 units (including its unscaled peak
            // correction), then truncates before the next effect.
            let value = sample * 2 ** 31;
            if (value > threshold && shift > 0) {
              value = (value - threshold) * limiter / (maximum - threshold) + threshold + shift;
              limited++;
            } else if (value < -threshold && shift < 0) {
              value = (value + threshold) * limiter / (maximum - threshold) - threshold + shift;
              limited++;
            } else value += shift * maximum;
            return Math.trunc(value) / 2 ** 31;
          })))
        };
        if (limited && warnings) {
          memory.reserve(512);
          stderr += `sox WARN dcshift: DCSHIFT limited ${limited} values (${Math.trunc(limited * 100 / (frames() * pcm.channels.length))} percent).\n`;
        }
      } else if (effect === "overdrive") {
        const values = effectArgs();
        const gainDb = numeric(values[0] ?? "20", "overdrive gain");
        const colour = numeric(values[1] ?? "20", "overdrive colour");
        if (values.length > 2 || gainDb < 0 || gainDb > 100 || colour < 0 || colour > 100)
          throw new Error("overdrive requires gain and colour from 0 to 100");
        checkWavOutput(frames() * pcm.channels.length, pcm.channels.length, 0);
        if (gainDb !== 0) {
          // Admit input/output work before processing in place; only two history values per channel.
          charge(frames() * pcm.channels.length * 5);
          const gain = 10 ** (gainDb / 20);
          for (const channel of pcm.channels) {
            let previousShape = 0, previousHighpass = 0;
            for (let frame = 0; frame < channel.length; frame++) {
              if (frame % 4096 === 0) charge(0);
              const dry = channel[frame]!;
              const driven = Math.max(-1, Math.min(1, dry * gain + colour / 200));
              // SoX 14.4.2 overdrive: cubic saturation, DC rejection, then dry/wet mix.
              const shaped = driven - driven * driven * driven / 3;
              const highpass = shaped - previousShape + .995 * previousHighpass;
              previousShape = shaped;
              previousHighpass = highpass;
              channel[frame] = Math.round((dry * .5 + highpass * .75) * 2 ** 31) / 2 ** 31;
            }
          }
        }
      } else if (effect === "tremolo") {
        const values = effectArgs();
        const speed = numeric(values[0], "tremolo speed");
        const depth = numeric(values[1] ?? "40", "tremolo depth");
        if (values.length > 2 || speed < 0 || speed > pcm.sampleRate / 2 || depth <= 0 || depth > 100)
          throw new Error("Invalid tremolo speed or depth");
        checkWavOutput(frames() * pcm.channels.length, pcm.channels.length, outputBytes);
        // One oscillator evaluation per frame, then in-place channel multiplication.
        // No modulation table or additional sample buffers are needed.
        charge(frames() * (pcm.channels.length + 1));
        // tremolo.c passes the derived offset to synth through six-digit %g text.
        const offset = Number((100 - depth / 2).toPrecision(6)) / 100;
        const amplitude = 1 - offset;
        // SoX output startup reduces synth's gain before integer narrowing.
        // Tremolo uses synth's amplitude modulation and inherits that headroom.
        const gain = !floating && bits < 32 ? 1 - 2 ** (31 - bits) / (2 ** 31 - 1) : 1;
        for (let frame = 0; frame < frames(); frame++) {
          if (frame % 4096 === 0) charge(0);
          // SoX 14.4.2 tremolo is a sine with 25% phase and 100-depth/2 offset.
          const phase = (frame * (speed / pcm.sampleRate) + .25) % 1;
          const factor = offset + amplitude * Math.sin(2 * Math.PI * phase);
          for (const channel of pcm.channels)
            channel[frame] = Math.round(channel[frame]! * factor * 2 ** 31 * gain) / 2 ** 31;
        }
      } else if (effect === "contrast") {
        const values = effectArgs();
        const enhancement = values.length ? numeric(values[0], "contrast enhancement") : 75;
        if (values.length > 1 || enhancement < 0 || enhancement > 100)
          throw new Error("Invalid contrast enhancement: expected 0 to 100");
        // The effect traversal is charged above before allocating these channels.
        // SoX 14.4.2 contrast.c truncates the scaled sine to its signed int32 sample.
        pcm = {
          ...pcm,
          channels: pcm.channels.map((channel) => memory.allocate(channel.byteLength, () => channel.map((sample, frame) => {
            if (frame % 4096 === 0) charge(0);
            const angle = sample * (Math.PI / 2);
            return Math.trunc(Math.sin(angle + enhancement / 750 * Math.sin(4 * angle)) * 2147483647) / 2147483648;
          })))
        };
      } else if (effect === "vol") {
        const values = effectArgs();
        const attachedDb = values[0]?.toLowerCase().endsWith("db");
        const separateDb = !attachedDb && values[1]?.toLowerCase() === "db";
        const power = !attachedDb && values[1] === "power";
        const amount = numeric(attachedDb ? values[0]!.slice(0, -2) : values[0], "vol gain");
        if (values.length > (attachedDb ? 2 : 3) ||
          (!attachedDb && values.length > 1 && !separateDb && !power && values[1] !== "amplitude"))
          throw new Error("vol expects GAIN [amplitude|dB|power [LIMITERGAIN]]");
        const gain = power ? Math.sign(amount) * Math.sqrt(Math.abs(amount))
          : attachedDb || separateDb ? 10 ** (amount / 20) : amount;
        if (!Number.isFinite(gain)) throw new Error("vol gain is out of range");
        const limiterValue = values[attachedDb ? 1 : 2];
        const limiter = limiterValue === undefined ? undefined : numeric(limiterValue, "vol limiter gain");
        if (limiter !== undefined && (limiter <= 0 || limiter >= 1 || Math.abs(gain) < 1))
          throw new Error("vol limiter gain must be between 0 and 1 with an absolute amplitude gain of at least 1");
        const threshold = limiter === undefined ? Infinity
          : (1 - 2 ** -31) * (1 - limiter) / (Math.abs(gain) - limiter);
        let limited = 0;
        // The effect traversal is charged above before allocating these channels.
        pcm = {
          ...pcm,
          channels: pcm.channels.map((channel) => memory.allocate(channel.byteLength, () => channel.map((sample, frame) => {
            if (frame % 4096 === 0) charge(0);
            let value = sample * gain;
            if (limiter !== undefined && gain !== 1 && Math.abs(sample) > threshold) {
              // SoX vol.c compresses only peaks, using signed PCM32's positive maximum.
              value = Math.sign(sample) * ((1 - 2 ** -31) - limiter * ((1 - 2 ** -31) - Math.abs(sample)));
              limited++;
            }
            // SoX vol.c truncates in-range samples to int32 before the next effect.
            return Math.abs(value) < 1 ? Math.trunc(value * 2 ** 31) / 2 ** 31 : value;
          })))
        };
        if (limited && warnings) {
          memory.reserve(512);
          stderr += `sox WARN vol: limited ${limited} values (${Math.trunc(limited * 100 / (frames() * pcm.channels.length))} percent).\n`;
        }
      } else if (effect === "norm" || effect === "gain") {
        const normalized = effect === "norm" || args[i + 1] === "-n";
        const limited = effect === "gain" && args[i + 1] === "-l";
        if (effect === "gain" && (normalized || limited)) next();
        const db = optional() ? numeric(next(), "gain") : 0;
        const gain = 10 ** (db / 20);
        if (!Number.isFinite(gain)) throw new Error("Gain is out of range");
        const limiter = limited ? (1 - 1 / gain) / (2 ** 31 - 1) : 0;
        pcm = normalized
          ? memory.allocate(frames() * pcm.channels.length * 8, () => normalize(pcm, db + 20 * Math.log10(1 - 2 ** -31)))
          : { ...pcm, channels: pcm.channels.map((ch) => memory.allocate(ch.byteLength, () => ch.map((value, frame) => {
            if (frame % 4096 === 0) charge(0);
            if (!limited) return value * gain;
            // SoX gain.c limits before the shared gain rounding and clipping.
            const sample = value * gain * 2 ** 31;
            if (sample === 0) return 0;
            const result = 1 / (1 / sample + Math.sign(sample) * limiter);
            return result / 2 ** 31;
          }))) };
      } else if (effect === "downsample") {
        const values = effectArgs();
        const factor = numeric(values[0] ?? "2", "downsample factor");
        if (values.length > 1 || !Number.isInteger(factor) || factor < 1 || factor > 16384)
          throw new Error("downsample factor must be an integer from 1 to 16384");
        // Preserve the CLI output rate unless explicitly changed by -r or rate.
        defaultRate ??= source.sampleRate;
        if (factor !== 1) {
          const length = Math.ceil(frames() / factor);
          check(length);
          const selected = pcm.channels.map(() => memory.allocate(length * 8, () => new Float64Array(length)));
          for (let block = 0; block < length; block += 4096) {
            charge(0);
            for (let channel = 0; channel < selected.length; channel++)
              for (let frame = block; frame < Math.min(length, block + 4096); frame++)
                selected[channel]![frame] = pcm.channels[channel]![frame * factor]!;
            yield;
          }
          pcm = { sampleRate: pcm.sampleRate / factor, channels: selected };
        }
      } else if (effect === "speed") {
        const values = effectArgs();
        if (values.length !== 1) throw new Error("Expected speed factor[c]");
        const value = values[0]!;
        const cents = value.endsWith("c");
        const amount = numeric(cents ? value.slice(0, -1) : value, "speed");
        const factor = cents ? 2 ** (amount / 1200) : amount;
        const sampleRate = pcm.sampleRate * factor;
        if (!Number.isFinite(sampleRate) || sampleRate < 1 || sampleRate > 0xffffffff)
          throw new Error("Invalid speed sample rate");
        // Speed relabels samples; the existing rate effect handles any resampling.
        defaultRate ??= source.sampleRate;
        pcm = { ...pcm, sampleRate };
      } else if (effect === "upsample") {
        const values = effectArgs();
        const factor = values.length ? numeric(values[0], "upsample factor") : 2;
        if (values.length > 1 || !Number.isInteger(factor) || factor < 1 || factor > 256)
          throw new Error("Invalid upsample factor (expected 1–256)");
        const sampleRate = pcm.sampleRate * factor;
        if (!Number.isFinite(sampleRate) || sampleRate > 0xffffffff)
          throw new Error("Invalid upsample sample rate");
        defaultRate ??= source.sampleRate;
        if (factor !== 1) {
          const length = frames() * factor;
          check(length);
          bound(outputSamples + length * pcm.channels.length, 1);
          charge(length * pcm.channels.length);
          checkWavOutput(length * pcm.channels.length, pcm.channels.length, 0);
          const channels: Float64Array[] = [];
          for (const channel of pcm.channels) {
            const expanded = memory.allocate(length * 8, () => new Float64Array(length));
            for (let frame = 0; frame < channel.length; frame++) {
              if (frame % 4096 === 0) {
                yield;
                charge(0);
              }
              expanded[frame * factor] = channel[frame]!;
            }
            channels.push(expanded);
          }
          pcm = { sampleRate, channels };
        }
      } else if (effect === "rate") {
        const settings = rateOptions(effectArgs(), output.rate ?? pcm.sampleRate);
        // Materialized resampling includes its EOF drain. A following trim
        // cannot restart input that the resampler has already finished.
        draining ||= settings.rate !== pcm.sampleRate;
        pcm = rateAudio(pcm, settings, check, charge, 0, memory);
        defaultRate = pcm.sampleRate;
      } else if (effect === "channels") {
        const count = numeric(next(), "channels");
        channels(count);
        defaultChannels = count;
      } else if (effect === "remix" || effect === "oops") {
        const values = effectArgs();
        if (effect === "oops" && values.length) throw new Error("oops takes no arguments");
        // SoX defines oops as this remix alias: unity left minus right, twice.
        const matrix = remixMatrix(
          pcm.channels.length,
          effect === "oops" ? ["1,2i", "1,2i"] : values,
          (count) => {
            check(frames(), count);
            charge(frames() * count * pcm.channels.length);
            if (effect === "oops") checkWavOutput(frames() * count, count, 0);
          }
        );
        pcm = memory.allocate(frames() * matrix.length * 8, () => remix(pcm, matrix.length, matrix));
        defaultChannels = matrix.length;
      } else if (effect === "swap") {
        pcm = {
          ...pcm,
          channels: pcm.channels.map((channel, index, channels) => channels[index ^ 1] ?? channel)
        };
      } else if (effect === "reverse") {
        // Reverse emits samples only after consuming and draining its input.
        draining = true;
        pcm = { ...pcm, channels: pcm.channels.map((ch) => memory.allocate(ch.byteLength, () => ch.slice()).reverse()) };
      } else if (effect === "fade") {
        let shape = "l";
        if (["q", "h", "t", "l", "p"].includes(args[i + 1] ?? "")) shape = next()!;
        const fadeIn = time(next());
        const hasStop = optional();
        const stop = hasStop ? time(next()) : frames() / pcm.sampleRate;
        const fadeOut = optional() ? time(next()) : hasStop ? fadeIn : 0;
        const duration = frames() / pcm.sampleRate;
        const length =
          stop > duration
            ? frames() + Math.round((stop - duration) * pcm.sampleRate)
            : stop > 0
              ? Math.round(stop * pcm.sampleRate)
              : frames();
        check(length);
        // Admit both the resize copy and the fade traversal before either allocates.
        charge(Math.max(1, length * pcm.channels.length * (stop > 0 ? 2 : 1)));
        if (firstEffect && hasStop && stop > 0 && frames() > 0 && stop <= duration) stopped = true;
        if (stop > duration && warnings)
          stderr += "sox WARN fade: End time past end of audio. Padding with silence\n";
        if (stop > 0) {
          pcm = memory.allocate(length * pcm.channels.length * 8, () => stop < duration ? trim(pcm, 0, stop) : pad(pcm, 0, stop - duration));
        }
        const lead = Math.round(fadeIn * pcm.sampleRate),
          trail = Math.round(fadeOut * pcm.sampleRate);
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
            memory.allocate(ch.byteLength, () => ch.map(
              (value, index) =>
                value *
                curve(Math.min(1, lead ? index / lead : 1)) *
                curve(Math.min(1, trail ? (length - index) / trail : 1))
            ))
          )
        };
      } else if (effect === "synth") {
        const result = yield* synthAudio(
          pcm,
          effectArgs(),
          !buffers.length && frames() === 0 && output.channels === undefined,
          check,
          charge,
          memory
        );
        const emptyInput = buffers.length > 0 && frames() === 0;
        pcm = emptyInput
          ? { ...result.pcm, channels: result.pcm.channels.map(() => new Float64Array(0)) }
          : result.pcm;
        if (firstEffect) {
          consumed = Math.min(consumed, frames());
          stopped = !emptyInput && result.stopped;
        }
      } else if (effect === "stat" || effect === "stats") {
        charge(frames() * pcm.channels.length * (effect === "stats" ? 2 : 1));
        const options = effectArgs();
        const reports = effect === "stat"
          ? statAudio(pcm, options, firstInput?.bits === 8, charge, memory)
          : [statsAudio(pcm, options, charge)];
        for (const report of reports) {
          if (!warnings && report.startsWith("sox WARN ")) continue;
          // Statistics and spectrum rows are ASCII; admit before retaining text.
          charge(report.length);
          outputBytes += report.length;
          if (outputBytes > (limits.maxOutputBytes ?? 32 * 1024 * 1024))
            throw new Error("Output byte limit exceeded");
          memory.reserve(report.length * 2 + 64);
          stderr += report;
        }
      } else throw new Error(`Unsupported effect ${effect}`);
      check();
      memory.retain([...keep, ...rendered.flatMap(audio => audio.channels), ...parts.flatMap(audio => audio.channels), ...pcm.channels, ...profiles.map(profile => profile.bytes)]);
      // Guarding supplies headroom to DSP effects; explicit gain and vol still clip,
      // as in SoX. Floating-point intermediates retain that headroom until output.
      if (!(options.guard || options.norm !== undefined) || effect === "gain" || effect === "norm" || effect === "vol")
        clip(pcm, effect);
    }
    const finalRate = output.rate ?? defaultRate;
    if (finalRate !== undefined && finalRate !== pcm.sampleRate) {
      pcm = rateAudio(pcm, { rate: finalRate }, check, charge, 0, memory);
    }
    const finalChannels = output.channels ?? defaultChannels;
    if (finalChannels !== undefined && finalChannels !== pcm.channels.length) {
      channels(finalChannels);
    }
    memory.retain([...keep, ...rendered.flatMap(audio => audio.channels), ...parts.flatMap(audio => audio.channels), ...pcm.channels, ...profiles.map(profile => profile.bytes)]);
    return { pcm, consumed, stopped };
  };
  const chains: string[][] = [[]];
  for (const arg of args) {
    if (arg === ":") chains.push([]);
    else chains.at(-1)!.push(arg);
  }
  for (const chain of chains)
    if (chain.some((arg) => arg === "newfile" || arg === "restart") && chain.length !== 1)
      throw new Error("newfile and restart must be separate effect chains");
  const multiple = chains.some((chain) => chain[0] === "newfile");
  let outputSamples = 0;
  let outputFrames = 0;
  let exitCode = 0;
  for (const stream of streams) {
    const trimLengths = chains.map(() => [] as number[]);
    // A format change in sequence mode reopens a normal output file.
    if (!multiple) {
      if (options.noClobber && rendered.length) {
        exitCode = 2;
        break;
      }
      rendered.length = 0;
      outputClips.length = 0;
      outputSamples = 0;
    }
    let offset = 0,
      chainIndex = 0;
    parts = [];
    const finish = () => {
      if (!parts.length) return;
      if (rendered.length + profiles.length >= (limits.maxFiles ?? 64)) throw new Error("Output file limit exceeded");
      const frames = parts.reduce((sum, part) => sum + part.channels[0]!.length, 0);
      bound(frames, parts[0]!.channels.length);
      charge(frames * parts[0]!.channels.length);
      let clipped = 0;
      const first = parts[0]!;
      if (parts.some(part => !Number.isInteger(part.sampleRate) || part.sampleRate <= 0 ||
        part.sampleRate > 0xffffffff || part.channels.some(channel => channel.length !== part.channels[0]!.length)))
        throw new Error("Invalid PCM audio");
      if (parts.some(part => part.sampleRate !== first.sampleRate || part.channels.length !== first.channels.length))
        throw new Error("Concatenation requires matching sample rates and channels");
      // Count while copying the final output, without another traversal or PCM buffer.
      // Guard/normalization is counted later, in its existing gain clipping pass.
      const threshold = options.guard || options.norm !== undefined ? Infinity : outputClipThreshold;
      rendered.push(memory.allocate(frames * first.channels.length * 8, () => ({
        sampleRate: first.sampleRate,
        channels: first.channels.map((_, channel) => {
          const result = new Float64Array(frames);
          let offset = 0;
          for (const part of parts)
            for (const sample of part.channels[channel]!) {
              if (offset % 4096 === 0) charge(0);
              if (!Number.isFinite(sample)) throw new Error("Invalid PCM audio");
              if (sample >= threshold) clipped++;
              result[offset++] = sample;
            }
          return result;
        })
      })));
      outputClips.push(clipped);
      parts = [];
    };
    let restartOffset = -1;
    while (chainIndex < chains.length) {
      charge(1);
      const chain = chains[chainIndex++]!;
      if (chain[0] === "newfile") {
        finish();
        continue;
      }
      if (chain[0] === "restart") {
        if (offset === restartOffset)
          throw new Error("Effect chain restart made no input progress");
        restartOffset = offset;
        chainIndex = 0;
        continue;
      }
      const source = {
        ...stream,
        channels: stream.channels.map((channel) => channel.subarray(offset))
      };
      const result = yield* runChain(source, chain, trimLengths[chainIndex - 1]!);
      if (result.plot !== undefined) {
        memory.retain([result.plot]);
        return { outputs: [], outputClips: [], profiles: [], stdout: result.plot, stderr: "", exitCode: 2 };
      }
      outputFrames += result.pcm.channels[0]!.length;
      outputSamples += result.pcm.channels[0]!.length * result.pcm.channels.length;
      bound(outputSamples, 1);
      if (output.type !== "null") parts.push(result.pcm);
      offset += result.consumed;
      if (offset >= stream.channels[0]!.length && !result.stopped) break;
    }
    finish();
  }
  // Bounded processing reports completion once, without per-sample text.
  // The command awaits the invocation stderr sink after all output writes succeed.
  if (options.progress) memory.reserve(512);
  if (options.progress) stderr += `Out: ${outputFrames} samples\nDone.\n`;
  if (output.type === "null") return { outputs: [], outputClips, profiles, stderr, exitCode: 0 };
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
  const outputs = rendered.map((pcm, index) => {
    const wavSize = checkWavOutput(pcm.channels[0]!.length * pcm.channels.length, pcm.channels.length, outputBytes);
    const extensible = wav && !floating && (pcm.channels.length > 2 || bits > 16);
    if (extensible) charge(wavSize!);
    if (wavSize !== undefined && output.endian === "be") charge(wavSize);
    if (options.guard || options.norm !== undefined) {
      charge(pcm.channels[0]!.length * pcm.channels.length * 2);
      let peak = 0;
      for (const channel of pcm.channels)
        for (const sample of channel) peak = Math.max(peak, Math.abs(sample));
      const ceiling = floating ? 1 - 2 ** -31 : 1 - 2 ** (1 - bits);
      // SoX ostart reserves half an output step only when narrowing PCM32.
      const guardCeiling = floating ? ceiling : bits === 32 ? 1 : 1 - 2 ** (31 - bits) / (2 ** 31 - 1);
      const gain =
        options.norm !== undefined
          ? (options.norm === 0 ? ceiling : 10 ** (options.norm / 20)) / (peak || 1)
          : Math.min(1, guardCeiling / (peak || 1));
      pcm = {
        ...pcm,
        channels: pcm.channels.map((channel) => memory.allocate(channel.byteLength, () => channel.map((sample, frame) => {
          if (frame % 4096 === 0) charge(0);
          return sample * gain;
        })))
      };
      clip(pcm, "gain", index);
    }
    const payloadBytes = pcm.channels[0]!.length * pcm.channels.length * bits / 8;
    // WAV serialization retains a PCM payload, metadata chunks, and the final file.
    const releaseEncoding = memory.reserve(wav ? wavSize! * 3 : 0);
    const bytes =
      !wav
        ? writeFormat(pcm, output, tags, bits, floating, memory,
          (limits.maxOutputBytes ?? 32 * 1024 * 1024) - outputBytes, charge, firstInput?.comments, options.repeatable)
        : memory.allocate(wavSize!, () => {
            const encoded = encodeWav(pcm, {
              bitsPerSample: bits as WavOptions["bitsPerSample"] & number,
              float: floating,
              ...(tagValues.length && { tags })
            });
            return extensible ? extendPcmWav(encoded, pcm.channels[0]!.length) : encoded;
          });
    releaseEncoding();
    if (wav && output.endian === "be") wavToRifx(bytes, bits / 8);
    if (wav && bits === 8 && (output.reverseNibbles || output.reverseBits)) {
      // encodeWav places its data payload after the admitted header and before padding.
      const dataOffset = wavHeaderBytes + (extensible ? 36 : 0);
      reversePcm8(bytes.subarray(dataOffset, dataOffset + payloadBytes), output, charge);
    }
    outputBytes += bytes.length;
    if (outputBytes > (limits.maxOutputBytes ?? 32 * 1024 * 1024))
      throw new Error("Output byte limit exceeded");
    return bytes;
  });
  memory.retain([...outputs, ...profiles.map(profile => profile.bytes)]);
  return { outputs, outputClips, profiles, stderr, exitCode };
}
