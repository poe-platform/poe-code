/** One-sided magnitudes of a sine-windowed, power-of-two sample buffer. */
export function scopeSpectrum(values: readonly number[]): Float64Array {
  const size = values.length;
  const real = Float64Array.from(values, (value, i) => value * Math.sin(Math.PI * i / size));
  const imaginary = new Float64Array(size);
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [real[i], real[j]] = [real[j]!, real[i]!];
  }
  for (let span = 2; span <= size; span *= 2) {
    for (let start = 0; start < size; start += span) {
      for (let offset = 0; offset < span / 2; offset++) {
        const angle = -2 * Math.PI * offset / span, cos = Math.cos(angle), sin = Math.sin(angle);
        const a = start + offset, b = a + span / 2;
        const re = real[b]! * cos - imaginary[b]! * sin;
        const im = real[b]! * sin + imaginary[b]! * cos;
        real[b] = real[a]! - re; imaginary[b] = imaginary[a]! - im;
        real[a] = real[a]! + re; imaginary[a] = imaginary[a]! + im;
      }
    }
  }
  return Float64Array.from(real.subarray(0, size / 2), (re, i) => Math.hypot(re, imaginary[i]!) / size);
}
