// In-place radix-2 transform; the inverse consumes complex input and normalizes.
export function transformSpectrum(
  real: Float64Array,
  imaginary: Float64Array,
  length: number,
  charge: (work: number) => void,
  signal?: AbortSignal,
  inverse = false
): void {
  charge(length);
  if (!inverse) imaginary.fill(0, 0, length);
  for (let i = 0, reversed = 0; i < length; i++) {
    if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
    if (i < reversed) {
      [real[i], real[reversed]] = [real[reversed]!, real[i]!];
      [imaginary[i], imaginary[reversed]] = [imaginary[reversed]!, imaginary[i]!];
    }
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
      const angle = (inverse ? 2 : -2) * Math.PI * j / width;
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
  if (inverse) {
    charge(length);
    for (let i = 0; i < length; i++) {
      if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
      real[i] = real[i]! / length;
      imaginary[i] = imaginary[i]! / length;
    }
  }
}
