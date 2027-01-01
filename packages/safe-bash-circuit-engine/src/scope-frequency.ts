import type { ScopeState } from "./types.js";

/** Frequency is measured on the scope's fixed clock, including adaptive solves. */
export function scopeFrequency(history: ScopeState, plot: number, slots: number, interval: number): number | undefined {
  const buffer = Math.max(256, 2 ** Math.ceil(Math.log2(slots)));
  const completed = history.pending ? history.samples.slice(0, -1) : history.samples;
  const values = completed.map(sample => sample.coupled?.[buffer] ?? sample);
  const samples = values.map((sample, index) =>
    Math.min(sample.minimum[plot]!, values[index - 1]?.values[plot] ?? 0) / 2
    + Math.max(sample.maximum[plot]!, values[index - 1]?.values[plot] ?? 0) / 2
  ).slice(-slots);
  if (samples.length < 2) return;
  // The empty part of the visible scope is zero-filled during startup.
  samples.unshift(...Array<number>(Math.max(0, slots - samples.length)).fill(0));
  const min = Math.min(...samples), max = Math.max(...samples);
  const midpoint = min / 2 + max / 2, hysteresis = max / 10 - min / 10;
  const lower = midpoint - hysteresis, upper = midpoint + hysteresis;
  const edges: number[] = [];
  // An initial baseline can arm the first edge; a truncated retained history
  // has no observed preceding crossing and must wait for a low excursion.
  let armed = completed[0]?.start === 0 && samples[0]! <= lower, crossing: number | undefined;
  for (let index = 1; index < samples.length; index++) {
    const previous = samples[index - 1]!, value = samples[index]!;
    if (previous <= midpoint && value > midpoint)
      crossing = index - 1 + (midpoint / 2 - previous / 2) / (value / 2 - previous / 2);
    if (value <= lower) armed = true;
    if (armed && value > upper && crossing !== undefined) {
      edges.push(crossing); armed = false;
    }
  }
  if (edges.length < 2) return;
  const periods = edges.slice(1).map((edge, index) => edge - edges[index]!);
  const mean = periods.reduce((sum, period) => sum + period, 0) / periods.length;
  const deviation = Math.sqrt(periods.reduce((sum, period) => sum + (period - mean) ** 2, 0) / periods.length);
  // Irregular crossings do not establish a stable frequency readout.
  if (deviation > mean * .05) return;
  const frequency = 1 / (mean * interval);
  return Number.isFinite(frequency) && frequency > 0 ? frequency : undefined;
}
