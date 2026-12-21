import { gcd } from './binary.js';

// FFmpeg's standard-rate search uses twelfths through 30 fps, integers through
// 60 fps, high-speed rates, and the common NTSC fractions (libavformat/demux.c).
const STANDARD_RATES = [
  ...Array.from({ length: 360 }, (_, i) => (i + 1) * 1001),
  ...Array.from({ length: 30 }, (_, i) => (i + 31) * 1001 * 12),
  ...[80, 120, 240].map(rate => rate * 1001 * 12),
  ...[24, 30, 60, 12, 15, 48].map(rate => rate * 1000 * 12)
];

/** FFmpeg rounds a guessed average to the nearest standard rate within 1%. */
export function standardAverageFrameRate(numerator: number, denominator: number): string | undefined {
  if (numerator <= 0 || denominator <= 0) return;
  const average = numerator / denominator;
  let bestError = 0.01, bestRate = 0;
  for (const rate of STANDARD_RATES) {
    const error = Math.abs(average / (rate / (12 * 1001)) - 1);
    if (error < bestError) {
      bestError = error;
      bestRate = rate;
    }
  }
  if (!bestRate) return;
  const divisor = gcd(bestRate, 12 * 1001);
  return `${bestRate / divisor}/${12 * 1001 / divisor}`;
}

/** Constant-size DTS statistics shared by resident and source MP4 probing. */
export class Mp4FrameRate {
  static readonly memoryBytes = STANDARD_RATES.length * 4 * Float64Array.BYTES_PER_ELEMENT;
  private readonly errors = new Float64Array(STANDARD_RATES.length * 4);
  private previousDts: number | undefined;
  private durationCount = 0;
  private durationSum = 0;
  private durationGcd = 0;
  private ticks = 0;
  private firstDuration = 0;
  private previousDuration = 0;
  private durationRuns = 0;
  private lastRunCount = 0;

  constructor(private readonly timescale: number) {}

  add(dts: number, duration: number): void {
    if (!this.durationRuns) this.firstDuration = duration;
    if (!this.durationRuns || duration !== this.previousDuration) {
      this.durationRuns++;
      this.lastRunCount = 0;
    }
    this.lastRunCount++;
    this.previousDuration = duration;
    this.ticks += duration;
    const last = this.previousDts;
    this.previousDts = dts;
    if (last === undefined || dts <= last) return;
    this.durationCount++;
    this.durationSum += dts - last;
    // The initial intervals can contain decoder startup jitter.
    if (this.durationCount > 3) this.durationGcd = gcd(this.durationGcd, dts - last);
    for (let i = 0; i < STANDARD_RATES.length; i++) {
      const offset = i * 4;
      if (this.errors[offset + 1]! >= 1e10) continue;
      const scaled = dts / this.timescale * STANDARD_RATES[i]! / (1001 * 12);
      for (let phase = 0; phase < 2; phase++) {
        const value = scaled + phase * 0.5;
        const floor = Math.floor(value);
        // Match llrint's nearest-even rounding, including negative timestamps.
        const rounded = value - floor === 0.5 ? floor + Math.abs(floor % 2) : Math.round(value);
        const error = value - rounded;
        this.errors[offset + phase * 2]! += error;
        this.errors[offset + phase * 2 + 1]! += error * error;
      }
      if (this.durationCount % 10 === 0 && this.variance(offset) > 0.04 && this.variance(offset + 2) > 0.04) {
        this.errors[offset + 1] = this.errors[offset + 3] = 2e10;
      }
    }
  }

  private variance(offset: number): number {
    const mean = this.errors[offset]! / this.durationCount;
    return this.errors[offset + 1]! / this.durationCount - mean * mean;
  }

  rate(): string | undefined {
    let numerator = 0, denominator = 1;
    // MOV accepts constant STTS, including a differently sized terminal frame.
    if (this.firstDuration > 0 && (this.durationRuns === 1 || this.durationRuns === 2 && this.lastRunCount === 1)) {
      numerator = this.timescale;
      denominator = this.firstDuration;
    } else if (this.durationCount > 15 && this.durationGcd > Math.max(1, this.timescale / 500)) {
      numerator = this.timescale;
      denominator = this.durationGcd;
    } else if (this.durationCount > 1) {
      let bestError = 0.01;
      for (let i = 0; i < STANDARD_RATES.length; i++) {
        const rate = STANDARD_RATES[i]!;
        if (this.ticks / this.timescale < 1001 * 11.5 / rate ||
            this.durationSum / (this.timescale * this.durationCount) < 1001 * 12 * 0.8 / rate) continue;
        for (let phase = 0; phase < 2; phase++) {
          const error = this.variance(i * 4 + phase * 2);
          if (error < bestError && bestError > 1e-9) {
            bestError = error;
            numerator = rate;
            denominator = 1001 * 12;
          }
        }
      }
      if (numerator / denominator >= 1.01 * this.timescale) return;
    }
    if (!numerator) return;
    const divisor = gcd(numerator, denominator);
    return `${numerator / divisor}/${denominator / divisor}`;
  }
}
