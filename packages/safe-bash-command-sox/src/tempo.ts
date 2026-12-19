import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { numeric } from "./parameters.js";

// Waveform-similarity overlap-add. All channels share the same splice positions.
export function tempoAudio(
  pcm: PcmAudio,
  effect: string,
  args: readonly string[],
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void,
  checkOutput: (samples: number) => void,
  memory = new AudioMemory()
): PcmAudio {
  let index = 0,
    quick = false,
    profile = "";
  while (args[index]?.startsWith("-") && !Number.isFinite(Number(args[index]))) {
    for (const flag of args[index++]!.slice(1)) {
      if (flag === "q") quick = true;
      else if (effect === "tempo" && "msl".includes(flag)) profile = flag;
      else throw new Error(`Invalid ${effect} option`);
    }
  }
  const value = numeric(args[index++], effect === "pitch" ? "pitch shift" : "tempo factor");
  // SoX passes the pitch ratio to tempo with six significant digits.
  const factor = effect === "pitch" ? Number((2 ** (-value / 1200)).toPrecision(6)) : value;
  if (factor < 0.1 || factor > 100 || !Number.isFinite(factor))
    throw new Error("Tempo factor must be between 0.1 and 100");
  const preset =
    profile === "m"
      ? [82, 1, 7, 6]
      : profile === "s"
        ? [35, 0.33, 2.5, 2.14]
        : profile === "l"
          ? [20, 1, 2, 2]
          : [82, 0, 6.833, 5.587];
  const segmentMs =
    args[index] === undefined
      ? Math.max(10, preset[0]! / Math.max(factor ** preset[1]!, 1))
      : numeric(args[index++], "segment");
  const searchMs =
    args[index] === undefined
      ? profile === "l"
        ? 0
        : segmentMs / preset[3]!
      : numeric(args[index++], "search");
  const overlapMs =
    args[index] === undefined ? segmentMs / preset[2]! : numeric(args[index++], "overlap");
  if (
    index < args.length ||
    segmentMs < 10 ||
    segmentMs > 120 ||
    searchMs < 0 ||
    searchMs > 30 ||
    overlapMs < 0 ||
    overlapMs > 30
  )
    throw new Error(`Invalid ${effect} window`);
  const rate = effect === "pitch" ? pcm.sampleRate / factor : pcm.sampleRate;
  if (factor === 1) return pcm;
  const segment = Math.round((pcm.sampleRate * segmentMs) / 1000);
  let overlap =
    Math.floor(
      Math.max((pcm.sampleRate * Math.min(overlapMs, segmentMs / 2)) / 1000 + 4.5, 16) / 8
    ) * 8;
  if (2 * overlap > segment) overlap -= 8;
  const search = Math.round((pcm.sampleRate * searchMs) / 1000);
  const hop = segment - overlap;
  if (overlap < 1 || hop < overlap) throw new Error("Sample rate too low for tempo window");
  const length = Math.round(pcm.channels[0]!.length / factor);
  check(length);
  check(segment + search);
  const count = Math.ceil(length / hop);
  charge(
    count *
      pcm.channels.length *
      (segment + overlap * (quick ? 64 + Math.ceil(search / 64) : Math.max(1, search)))
  );
  checkOutput(length * pcm.channels.length);
  const output = pcm.channels.map(() => memory.allocate(length * 8, () => new Float64Array(length)));
  let reads = 0;
  const sample = (c: number, at: number) => {
    // Work was admitted above; zero-cost checkpoints also observe cancellation
    // inside correlation searches, whose windows may dwarf the input clip.
    if (reads++ % 1024 === 0) charge(0);
    // SOX_SAMPLE_TO_FLOAT_32BIT rounds signed PCM32 to a 128-unit grid.
    // Arithmetic avoids int32 wrapping when positive full scale rounds to 1.
    return Math.floor((Math.trunc((pcm.channels[c]![at] ?? 0) * 2 ** 31) + 64) / 128) / 2 ** 24;
  };
  let previous = 0;
  for (let block = 0; block < count; block++) {
    const base = Math.round(factor * block * hop) - Math.floor(search / 2);
    let best = block === 0 ? Math.floor(search / 2) : quick ? Math.floor((search + 1) / 2) : 0;
    if (block > 0 && search > 0) {
      const difference = (position: number) => {
        let sum = 0;
        for (let i = 0; i < overlap; i++)
          for (let c = 0; c < pcm.channels.length; c++) {
            const delta = Math.fround(
              sample(c, previous + hop + i) - sample(c, base + position + i)
            );
            sum = Math.fround(sum + Math.fround(delta * delta));
          }
        return sum;
      };
      let least = difference(best);
      const candidate = (position: number) => {
        const score = difference(position);
        if (score < least) {
          least = score;
          best = position;
        }
      };
      if (quick) {
        for (let step = 64; step >= 1; step /= 4) {
          const center = best;
          for (const sign of [-1, 1]) {
            for (let distance = 1; distance < 4 || step === 64; distance++) {
              const position = center + sign * distance * step;
              if (position < 0 || position >= search) break;
              candidate(position);
            }
          }
        }
      } else for (let position = 1; position < search; position++) candidate(position);
    }
    const start = base + best;
    for (let c = 0; c < output.length; c++) {
      for (let i = 0; i < hop && block * hop + i < length; i++) {
        const fade = Math.fround(Math.fround(1 / overlap) * i);
        const value =
          block > 0 && i < overlap
            ? Math.fround(
                Math.fround(sample(c, previous + hop + i) * Math.fround(1 - fade)) +
                  Math.fround(sample(c, start + i) * fade)
              )
            : sample(c, start + i);
        // SOX_FLOAT_32BIT_TO_SAMPLE truncates only after float32 overlap.
        output[c]![block * hop + i] =
          Math.max(-(2 ** 31), Math.min(2 ** 31 - 1, Math.trunc(value * 2 ** 31))) / 2 ** 31;
      }
    }
    previous = start;
  }
  return { sampleRate: rate, channels: output };
}
