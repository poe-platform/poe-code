// Unnormalized radix-2 transform. VAD needs magnitudes only, so the sign of
// the imaginary part does not affect either spectral measurement.
export function vadTransform(
  real: Float64Array,
  imaginary: Float64Array,
  length: number,
  charge: (work: number) => void,
  signal?: AbortSignal
): void {
  charge(length);
  imaginary.fill(0, 0, length);
  for (let i = 0, reversed = 0; i < length; i++) {
    if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
    if (i < reversed) [real[i], real[reversed]] = [real[reversed]!, real[i]!];
    let bit = length >> 1;
    for (; reversed & bit; bit >>= 1) reversed ^= bit;
    reversed ^= bit;
  }
  for (let width = 2; width <= length; width *= 2) {
    signal?.throwIfAborted();
    charge(5 * length);
    const half = width / 2;
    for (let j = 0; j < half; j++) {
      if (j % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
      const angle = -2 * Math.PI * j / width;
      const cosine = Math.cos(angle), sine = Math.sin(angle);
      for (let a = j; a < length; a += width) {
        if (a % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
        const b = a + half;
        const re = real[b]! * cosine - imaginary[b]! * sine;
        const im = real[b]! * sine + imaginary[b]! * cosine;
        real[b] = real[a]! - re;
        imaginary[b] = imaginary[a]! - im;
        real[a] = real[a]! + re;
        imaginary[a] = imaginary[a]! + im;
      }
    }
  }
}
