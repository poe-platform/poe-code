import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { compandAudio } from "./audio-compand.js";

const defaultBands = "0.005,0.1 6 -47/-40,-34/-34,-17/-33 100 | 0.003,0.05 6 -47/-40,-34/-34,-17/-33 400 | 0.000625,0.0125 6 -47/-40,-34/-34,-15/-33 1600 | 0.0001,0.025 6 -47/-40,-34/-34,-31/-31,0/-30 6400 | 0,0.025 6 -38/-31,-28/-28,0/-25 22000";

export async function multibandCompandAudio(
  channels: readonly (Float32Array | Float64Array)[], sampleRate: number, filter: string, budget: MediaBudgetTracker, signal?: AbortSignal,
  frames?: readonly { start: number; end: number }[]
): Promise<Float64Array[]> {
  let argument = filter.includes("=") ? filter.slice(filter.indexOf("=") + 1) : defaultBands;
  if (argument.startsWith("args=")) argument = argument.slice(5);
  const length = channels[0]?.length ?? 0;
  const bands = argument.split("|").map(band => band.trim().split(" ").filter(Boolean));
  let delay = 0;
  for (const fields of bands) {
    if (fields.length < 4 || fields.length > 7) throw new Error("mcompand: expected rates, knee, points, crossover, and optional delay/volume/gain");
    const seconds = Number(fields[4] ?? "0");
    if (!Number.isFinite(seconds)) throw new Error("mcompand: invalid delay");
    // Native mcompand aligns every band to the longest delay and never drains
    // at EOF. Delays beyond the clip therefore produce only silence.
    delay = Math.max(delay, Math.min(length, Math.floor(seconds * sampleRate)));
  }
  budget.allocateMemory(length * channels.length * 8);
  const output = channels.map(() => new Float64Array(length));
  let remaining = channels;
  for (const fields of bands) {
    // FFmpeg parses the seventh (gain) field after building the transfer curve, so it has no effect.
    const [rates, knee, points, crossover, , volume = "-900"] = fields;
    const initialVolume = Number(volume);
    if (!Number.isFinite(initialVolume)) throw new Error("mcompand: invalid volume");
    const times = rates!.split(",");
    if (times.length % 2) throw new Error("mcompand: attack/decay rates must be paired");
    const frequency = Number(crossover);
    if (!Number.isFinite(frequency) || frequency < 0 || frequency >= sampleRate / 2) throw new Error("mcompand: crossover must be below half the sample rate");
    let low = remaining;
    if (frequency !== 0) {
      // Fourth-order Linkwitz-Riley crossover: square the Butterworth
      // low/high-pass numerator and common denominator polynomials.
      const w = 2 * Math.PI * frequency / sampleRate;
      const cosine = Math.cos(w);
      const alpha = Math.sin(w) / Math.sqrt(2);
      const square = (a: number, b: number, c: number) => {
        a /= 1 + alpha; b /= 1 + alpha; c /= 1 + alpha;
        return [a * a, 2 * a * b, 2 * a * c + b * b, 2 * b * c, c * c];
      };
      const lp = square((1 - cosine) / 2, 1 - cosine, (1 - cosine) / 2);
      const hp = square((1 + cosine) / 2, -(1 + cosine), (1 + cosine) / 2);
      const denominator = square(1 + alpha, -2 * cosine, 1 - alpha);
      budget.allocateMemory(length * channels.length * 16 + channels.length * 12 * 8);
      low = channels.map(() => new Float64Array(length));
      const high = channels.map(() => new Float64Array(length));
      const history = channels.map(() => ({ inputs: new Float64Array(4), lows: new Float64Array(4), highs: new Float64Array(4) }));
      // FFmpeg shares the crossover cursor across channels, processing each
      // audio frame channel by channel while retaining separate histories.
      let cursor = 0;
      for (const frame of frames ?? [{ start: 0, end: length }]) {
        for (let c = 0; c < channels.length; c++) {
          const { inputs, lows, highs } = history[c]!;
          for (let i = frame.start; i < frame.end; i++) {
            if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            const sample = remaining[c]![i]!;
            let l = lp[0]! * sample, h = hp[0]! * sample;
            for (let j = 1; j <= 4; j++) {
              const pos = (cursor - j) & 3;
              l += lp[j]! * inputs[pos]! - denominator[j]! * lows[pos]!;
              h += hp[j]! * inputs[pos]! - denominator[j]! * highs[pos]!;
            }
            inputs[cursor] = sample; lows[cursor] = l; highs[cursor] = h;
            cursor = (cursor + 1) & 3;
            low[c]![i] = l; high[c]![i] = h;
          }
        }
      }
      remaining = high;
    }
    const attacks = times.filter((_, i) => i % 2 === 0).join("|");
    const decays = times.filter((_, i) => i % 2 === 1).join("|");
    const { channels: processed } = await compandAudio(low, sampleRate,
      `compand=${attacks}:${decays}:${points!.split(",").join("|")}:${knee}:0`, budget, signal, undefined, initialVolume, delay);
    for (let c = 0; c < channels.length; c++) {
      for (let i = 0; i < length; i++) {
        if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        output[c]![i] = output[c]![i]! + processed[c]![i]!;
      }
    }
  }
  return output;
}
