// In-place transform; the inverse is unnormalized. Non-power-of-two lengths
// use Bluestein convolution with four caller-owned, power-of-two scratch planes.
// Butterfly stores round to the caller's buffer precision.
export function transform(
  real: Float32Array | Float64Array, imaginary: Float32Array | Float64Array,
  inverse = false, workspace?: Float32Array | Float64Array
): void {
  const n = real.length;
  if ((n & (n - 1)) !== 0) {
    const padded = 2 ** Math.ceil(Math.log2(2 * n - 1));
    if (!workspace || workspace.length < 4 * padded) throw new Error("FFT workspace is too small");
    const ar = workspace.subarray(0, padded), ai = workspace.subarray(padded, 2 * padded);
    const br = workspace.subarray(2 * padded, 3 * padded), bi = workspace.subarray(3 * padded, 4 * padded);
    workspace.fill(0);
    for (let i = 0; i < n; i++) {
      const angle = (inverse ? 1 : -1) * Math.PI * (i * i % (2 * n)) / n;
      const wr = Math.cos(angle), wi = Math.sin(angle);
      ar[i] = real[i]! * wr - imaginary[i]! * wi;
      ai[i] = real[i]! * wi + imaginary[i]! * wr;
      br[i] = wr; bi[i] = -wi;
      if (i > 0) { br[padded - i] = wr; bi[padded - i] = -wi; }
    }
    transform(ar, ai);
    transform(br, bi);
    for (let i = 0; i < padded; i++) {
      const r = ar[i]! * br[i]! - ai[i]! * bi[i]!;
      ai[i] = ar[i]! * bi[i]! + ai[i]! * br[i]!;
      ar[i] = r;
    }
    transform(ar, ai, true);
    for (let i = 0; i < n; i++) {
      const angle = (inverse ? 1 : -1) * Math.PI * (i * i % (2 * n)) / n;
      const wr = Math.cos(angle), wi = Math.sin(angle);
      real[i] = (ar[i]! * wr - ai[i]! * wi) / padded;
      imaginary[i] = (ar[i]! * wi + ai[i]! * wr) / padded;
    }
    return;
  }
  for (const ignored of radix2TransformSteps(real, imaginary, inverse)) { /* Synchronous callers consume all steps. */ }
}

// Power-of-two transforms yield after bounded chunks so asynchronous filters
// can enforce CPU budgets and cancellation even with unusually large windows.
export function* radix2TransformSteps(
  real: Float32Array | Float64Array, imaginary: Float32Array | Float64Array, inverse = false
): Generator<void> {
  const n = real.length;
  const singlePrecision = real instanceof Float32Array;
  let work = 0;
  for (let i = 1, j = 0; i < n; i++) {
    if (++work % 16384 === 0) yield;
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [real[i], real[j]] = [real[j]!, real[i]!];
      [imaginary[i], imaginary[j]] = [imaginary[j]!, imaginary[i]!];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    for (let k = 0; k < size / 2; k++) {
      const angle = (inverse ? 2 : -2) * Math.PI * k / size;
      // A quarter-turn has an exact zero real coefficient, observable by afftfilt predicates.
      let wr = k === size / 4 ? 0 : Math.cos(angle), wi = Math.sin(angle);
      if (singlePrecision) { wr = Math.fround(wr); wi = Math.fround(wi); }
      for (let a = k; a < n; a += size) {
        if (++work % 16384 === 0) yield;
        const b = a + size / 2;
        const r = singlePrecision
          ? Math.fround(Math.fround(real[b]! * wr) - Math.fround(imaginary[b]! * wi))
          : real[b]! * wr - imaginary[b]! * wi;
        const im = singlePrecision
          ? Math.fround(Math.fround(real[b]! * wi) + Math.fround(imaginary[b]! * wr))
          : real[b]! * wi + imaginary[b]! * wr;
        real[b] = real[a]! - r; imaginary[b] = imaginary[a]! - im;
        real[a] = real[a]! + r; imaginary[a] = imaginary[a]! + im;
      }
    }
  }
}

