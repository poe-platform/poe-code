import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { frequency, numeric, seconds } from "./parameters.js";

const waveforms = new Set([
  "sine",
  "square",
  "triangle",
  "sawtooth",
  "trapezium",
  "trapetz",
  "exp",
  "noise",
  "whitenoise",
  "tpdfnoise",
  "pinknoise",
  "brownnoise"
]);
const combinations = new Set(["create", "mix", "amod", "fmod"]);
const pinkPoles = [0.99886, 0.99332, 0.969, 0.8665, 0.55, -0.7616];
const pinkWeights = [0.0555179, 0.0750759, 0.153852, 0.3104856, 0.5329522, -0.016898];

function toneFrequency(text: string): number {
  if (text.startsWith("%")) return 440 * 2 ** (numeric(text.slice(1), "semitones") / 12);
  const note = "C D EF G A B".indexOf(text[0] ?? " ");
  if (note >= 0 && text[0] !== " ") {
    const accidental = text[1] === "#" ? 1 : text[1] === "b" ? -1 : 0;
    const octave = numeric(text.slice(accidental ? 2 : 1), "octave");
    if (!Number.isInteger(octave)) throw new Error("Invalid note octave");
    return 440 * 2 ** ((note + accidental + (octave - 4) * 12 - 9) / 12);
  }
  return frequency(text);
}

export function synthAudio(
  pcm: PcmAudio,
  args: readonly string[],
  inferChannels: boolean,
  check: (frames: number, channels: number) => void,
  charge: (samples: number) => void,
  memory = new AudioMemory()
): { pcm: PcmAudio; stopped: boolean } {
  let index = args[0] === "-n" ? 1 : 0;
  let duration: number | undefined;
  if (args[index] && "0123456789.".includes(args[index]![0]!)) {
    duration = seconds(args[index++], pcm.sampleRate);
    if (duration < 0) throw new Error("Negative synth duration");
  }
  const parameters = (defaults: readonly number[]) =>
    defaults.map((fallback, position) => {
      const token = args[index];
      if (token === undefined || waveforms.has(token)) return fallback;
      const value = numeric(token, "synth parameter") / 100;
      if (value < (position === 0 ? -1 : 0) || value > 1)
        throw new Error("Synth parameter out of range");
      index++;
      return value;
    });
  const master = parameters([0, 0, -1, -1, -1]);
  const channels: {
    kind: string;
    combine: string;
    start: number;
    end: number;
    sweep: string;
    params: number[];
  }[] = [];
  do {
    const kind = args[index++] ?? "sine";
    if (!waveforms.has(kind)) throw new Error(`Unsupported synth waveform ${kind}`);
    const combine = combinations.has(args[index] ?? "") ? args[index++]! : "create";
    let start = 440,
      end = 440,
      sweep = ":";
    const token = args[index];
    if (token !== undefined && !waveforms.has(token) && !token.startsWith("-")) {
      index++;
      // A leading signed semitone and the sign in an exponent are not sweep separators.
      let separator = -1;
      for (let i = 1; i < token.length; i++)
        if (
          ":+/-".includes(token[i]!) &&
          token[i - 1] !== "%" &&
          token[i - 1] !== "e" &&
          token[i - 1] !== "E"
        ) {
          separator = i;
          break;
        }
      start = toneFrequency(separator < 0 ? token : token.slice(0, separator));
      end = separator < 0 ? start : toneFrequency(token.slice(separator + 1));
      if (separator >= 0) {
        sweep = token[separator]!;
        if (duration === undefined) throw new Error("Synth sweeps require a duration");
        if (kind.endsWith("noise") || kind === "noise") throw new Error("Cannot sweep noise");
      }
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        end < 0 ||
        Math.max(start, end) > pcm.sampleRate / 2
      )
        throw new Error("Frequency exceeds Nyquist limit");
      if ((sweep === "/" || sweep === "-") && (!start || !end))
        throw new Error("Exponential sweeps require positive frequencies");
    }
    if (!kind.endsWith("noise") && start > pcm.sampleRate / 2)
      throw new Error("Frequency exceeds Nyquist limit");
    channels.push({ kind, combine, start, end, sweep, params: parameters(master) });
    if (channels.length > 64) throw new Error("Channel limit exceeded");
  } while (index < args.length);

  const inputLength = pcm.channels[0]!.length;
  if (duration === undefined && inputLength === 0)
    throw new Error("Null-input synthesis requires a bounded duration");
  const requested = duration === undefined ? inputLength : Math.round(duration * pcm.sampleRate);
  const length = inputLength ? Math.min(inputLength, requested) : requested;
  const count = inferChannels ? channels.length : pcm.channels.length;
  check(length, count);
  // Includes per-sample noise filtering and waveform evaluation, before allocation.
  charge(length * count * 12);
  return {
    stopped: duration !== undefined && requested <= inputLength,
    pcm: {
      sampleRate: pcm.sampleRate,
      channels: Array.from({ length: count }, (_, c) => {
        const { kind, combine, start, end, sweep, params } = channels[c % channels.length]!;
        const [offset = 0, phaseOffset = 0, shape1 = -1, shape2 = -1, shape3 = -1] = params;
        const p1 = shape1 < 0 ? (kind === "trapezium" || kind === "trapetz" ? 0.1 : 0.5) : shape1;
        const p2 =
          shape2 < 0
            ? kind === "trapezium" || kind === "trapetz"
              ? shape1 < 0
                ? 0.5
                : p1 <= 0.5
                  ? (1 - 2 * p1) / 2
                  : p1
              : 0.5
            : shape2;
        const p3 = shape3 < 0 ? (shape1 < 0 ? 0.6 : shape2 < 0 && p1 <= 0.5 ? p2 + p1 : 1) : shape3;
        let cycleStart = 0,
          brown = 0;
        const pink = memory.allocate(7 * 8, () => new Float64Array(7));
        const samples = memory.allocate(length * 8, () => new Float64Array(length));
        for (let i = 0; i < length; i++) {
          if (i % 4096 === 0) charge(0);
          const t = i / pcm.sampleRate;
          const fraction = requested ? i / requested : 0;
          let phase = start * t;
          if (sweep === ":") phase += ((end - start) * fraction * t) / 2;
          else if (sweep === "+") phase += ((end - start) * fraction * fraction * t) / 3;
          else if (sweep === "/" && start !== end) {
            const exponent = (Math.log(end / start) * pcm.sampleRate) / requested;
            phase = (start * Math.exp(exponent * t)) / exponent;
          } else if (sweep === "-") {
            const current = start * (end / start) ** fraction;
            if (current * (t - cycleStart) >= 1) cycleStart += 1 / current;
            phase = current * (t - cycleStart);
          }
          phase = (phase + phaseOffset) % 1;
          if (phase < 0) phase += 1;
          let value: number;
          if (kind === "sine") value = Math.sin(2 * Math.PI * phase);
          else if (kind === "square") value = phase < p1 ? 1 : -1;
          else if (kind === "sawtooth") value = 2 * phase - 1;
          else if (kind === "triangle")
            value = phase < p1 ? (2 * phase) / p1 - 1 : 1 - (2 * (phase - p1)) / (1 - p1);
          else if (kind === "trapezium" || kind === "trapetz")
            value =
              phase < p1
                ? (2 * phase) / p1 - 1
                : phase < p2
                  ? 1
                  : phase < p3
                    ? 1 - (2 * (phase - p2)) / (p3 - p2)
                    : -1;
          else if (kind === "exp")
            value =
              2 * 10 ** (-10 * p2 * (phase < p1 ? 1 - phase / p1 : 1 - (1 - phase) / (1 - p1))) - 1;
          else {
            value = Math.random() * 2 - 1;
            if (kind === "tpdfnoise") value = (value + Math.random() * 2 - 1) / 2;
            else if (kind === "brownnoise") {
              // Reject steps outside the bounded random walk. Charge retries too.
              while (Math.abs(brown + value / 16) > 1) {
                charge(1);
                value = Math.random() * 2 - 1;
              }
              brown += value / 16;
              value = brown;
            } else if (kind === "pinknoise") {
              // Paul Kellet's pink-noise filter: six poles plus a delayed white term.
              let sum = pink[6]! + value * 0.5362;
              for (let p = 0; p < 6; p++) {
                pink[p] = pink[p]! * pinkPoles[p]! + value * pinkWeights[p]!;
                sum += pink[p]!;
              }
              pink[6] = value * 0.115926;
              value = sum / 8;
            }
          }
          value = value * (1 - Math.abs(offset)) + offset;
          const input = pcm.channels[c]?.[i] ?? 0;
          value =
            combine === "mix"
              ? (value * (1 - 2 ** -31) + input) / 2
              : combine === "amod"
                ? ((value + 1) * input) / 2
                : combine === "fmod"
                  ? value * input
                  : value * (1 - 2 ** -31);
          samples[i] = Math.round(value * 2 ** 31) / 2 ** 31;
        }
        memory.free([pink]);
        return samples;
      })
    }
  };
}
