// FFmpeg's rfps estimator uses these standard rates, in this order, scaled by 12 * 1001.
const standardRates = [
  ...Array.from({ length: 360 }, (_, index) => (index + 1) * 1001),
  ...Array.from({ length: 30 }, (_, index) => (index + 31) * 12012),
  ...[80, 120, 240].map(rate => rate * 12012),
  ...[24, 30, 60, 12, 15, 48].map(rate => rate * 12000)
];

function reducedRate(numerator: bigint, denominator: bigint): string {
  let divisor = numerator, remainder = denominator;
  while (remainder) [divisor, remainder] = [remainder, divisor % remainder];
  return `${numerator / divisor}/${denominator / divisor}`;
}

/** Constant-memory nanosecond image2 timing statistics (libavformat/demux.c). */
export class ImageSequenceRate {
  private last: bigint | undefined;
  private count = 0;
  private duration = 0n;
  private gcd = 0n;
  private readonly errors = standardRates.map(() => [0, 0, 0, 0]);

  add(timestamp: bigint): void {
    const last = this.last;
    this.last = timestamp;
    if (last === undefined || timestamp <= last || timestamp - last >= 0x7fffffffffffffffn) return;
    const duration = timestamp - last;
    if (this.duration <= 0x7fffffffffffffffn - duration) {
      this.count++;
      this.duration += duration;
    }
    // Ignore initial jitter when finding a common timestamp interval.
    if (this.count > 3) {
      let remainder = duration;
      while (remainder) [this.gcd, remainder] = [remainder, this.gcd % remainder];
    }
    const seconds = Number(timestamp) * 1e-9;
    for (const [index, rate] of standardRates.entries()) {
      const errors = this.errors[index]!;
      if (errors[1]! >= 1e10) continue;
      const ticks = seconds * rate / 12012;
      for (let phase = 0; phase < 2; phase++) {
        const shifted = ticks + phase * 0.5;
        const floor = Math.floor(shifted);
        // C's llrint rounds exact halves to the nearest even integer.
        const rounded = shifted - floor === 0.5 ? floor + (floor % 2 !== 0 ? 1 : 0) : Math.round(shifted);
        const error = shifted - rounded;
        errors[phase * 2]! += error;
        errors[phase * 2 + 1]! += error * error;
      }
      if (this.count % 10 === 0 && [0, 2].every(offset =>
        errors[offset + 1]! / this.count - (errors[offset]! / this.count) ** 2 > 0.04)) {
        errors[1] = errors[3] = 2e10;
      }
    }
  }

  averageRate(rate: string): string {
    const [numerator, denominator] = rate.split("/").map(Number);
    // FFmpeg accepts the estimated rate only within one tick of the mean interval.
    return this.count > 2 && Math.abs(1_000_000_000 * denominator! / numerator! - Number(this.duration) / this.count) <= 1
      ? rate : "0/0";
  }

  rate(): string {
    if (this.count > 15 && this.gcd > 2_000_000n)
      return reducedRate(1_000_000_000n, this.gcd);
    let bestError = 0.01, bestRate = 0;
    if (this.count > 1) {
      const meanDuration = Number(this.duration) * 1e-9 / this.count;
      for (const [index, rate] of standardRates.entries()) {
        if (rate < 12012 || meanDuration < 12012 * 0.8 / rate) continue;
        const errors = this.errors[index]!;
        for (const offset of [0, 2]) {
          const error = errors[offset + 1]! / this.count - (errors[offset]! / this.count) ** 2;
          if (error < bestError && bestError > 1e-9) {
            bestError = error;
            bestRate = rate;
          }
        }
      }
    }
    return bestRate ? reducedRate(BigInt(bestRate), 12012n) : "1000000000/1";
  }
}
