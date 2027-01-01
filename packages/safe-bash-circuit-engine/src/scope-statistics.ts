import type { ScopeState } from "./types.js";

/** Periodic readings use complete rising-edge cycles in the visible history. */
export function scopeStatistics(history: ScopeState, plot: number, slots: number): { rms: number; average: number; duty: number } | undefined {
  const buffer = Math.max(256, 2 ** Math.ceil(Math.log2(slots)));
  const completed = history.pending ? history.samples.slice(0, -1) : history.samples;
  const values = completed.map(sample => sample.coupled?.[buffer] ?? sample);
  // A plotted interval includes the shared endpoint of its preceding bucket.
  // Empty startup history is not a measured signal or a complete cycle.
  const samples = values.map((sample, index) => ({
    min: Math.min(sample.minimum[plot]!, values[index - 1]?.values[plot] ?? 0),
    max: Math.max(sample.maximum[plot]!, values[index - 1]?.values[plot] ?? 0)
  })).slice(-slots);
  if (!samples.length) return;
  const min = Math.min(...samples.map(sample => sample.min)), max = Math.max(...samples.map(sample => sample.max));
  const threshold = min / 2 + max / 2, scale = Math.max(Math.abs(min), Math.abs(max));
  let first = -1, last = -1;
  for (let index = 1; index < samples.length; index++) {
    if (samples[index - 1]!.max <= threshold && samples[index]!.max > threshold) {
      if (first < 0) first = index;
      last = index;
    }
  }
  if (first === last) return;
  let squares = 0, sum = 0, high = 0;
  for (let index = first; index < last; index++) {
    const sample = samples[index]!, value = (sample.min / 2 + sample.max / 2) / scale;
    squares += value * value; sum += value;
    if (sample.max > threshold) high++;
  }
  const count = last - first;
  return { rms: scale * Math.sqrt(squares / count), average: scale * (sum / count), duty: Math.floor(100 * high / count) };
}
