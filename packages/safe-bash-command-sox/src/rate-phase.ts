import { AudioMemory } from "./memory.js";
// In-place radix-2 complex transform. Inverse transforms include normalization.
export function transform(real: Float64Array, imaginary: Float64Array, inverse: boolean): void {
  const length = real.length;
  for (let i = 1, j = 0; i < length; i++) {
    let bit = length / 2;
    while (j & bit) {
      j ^= bit;
      bit /= 2;
    }
    j ^= bit;
    if (i < j) {
      [real[i], real[j]] = [real[j]!, real[i]!];
      [imaginary[i], imaginary[j]] = [imaginary[j]!, imaginary[i]!];
    }
  }
  for (let size = 2; size <= length; size *= 2) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / size;
    for (let offset = 0; offset < length; offset += size) {
      for (let j = 0; j < size / 2; j++) {
        const a = offset + j,
          b = a + size / 2;
        const cosine = Math.cos(angle * j),
          sine = Math.sin(angle * j);
        const r = real[b]! * cosine - imaginary[b]! * sine;
        const im = real[b]! * sine + imaginary[b]! * cosine;
        real[b] = real[a]! - r;
        imaginary[b] = imaginary[a]! - im;
        real[a] = real[a]! + r;
        imaginary[a] = imaginary[a]! + im;
      }
    }
  }
  if (inverse)
    for (let i = 0; i < length; i++) {
      real[i] = real[i]! / length;
      imaginary[i] = imaginary[i]! / length;
    }
}

export function phaseFilter(
  filter: Float64Array,
  phase: number,
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void,
  memory = new AudioMemory()
): { coefficients: Float64Array; peak: number } {
  // Zero-padding makes the real cepstrum's periodic tail negligible at the FIR.
  const length = 2 ** (Math.floor(Math.log2(filter.length)) + 5);
  check(length * 3, 1);
  charge(4 * length * Math.log2(length) * 5);
  const real = memory.allocate(length * 8, () => new Float64Array(length)),
    imaginary = memory.allocate(length * 8, () => new Float64Array(length));
  const wraps = memory.allocate((length / 2 + 1) * 8, () => new Float64Array(length / 2 + 1));
  real.set(filter);
  transform(real, imaginary, false);
  let previous = 0,
    unwrapped = 0,
    previousUnwrapped = 0,
    changes = 0;
  for (let i = 0; i <= length / 2; i++) {
    const angle = Math.atan2(-imaginary[i]!, real[i]!);
    const delta = angle - previous;
    if (delta < -1.4 * Math.PI) unwrapped += 2 * Math.PI;
    if (delta > 1.4 * Math.PI) unwrapped -= 2 * Math.PI;
    const continuous = angle + unwrapped;
    if (Math.abs(continuous - previousUnwrapped) > 0.7 * Math.PI) changes += Math.PI;
    wraps[i] = changes;
    previous = angle;
    previousUnwrapped = continuous;
    const magnitude = Math.hypot(real[i]!, imaginary[i]!);
    real[i] = magnitude ? Math.log(magnitude) : -26;
    imaginary[i] = 0;
    if (i > 0 && i < length / 2) {
      real[length - i] = real[i]!;
      imaginary[length - i] = 0;
    }
  }
  transform(real, imaginary, true);
  for (let i = 1; i < length / 2; i++) {
    real[i] = 2 * real[i]!;
    real[i + length / 2] = 0;
  }
  imaginary.fill(0);
  transform(real, imaginary, false);
  const fraction = Math.min(phase, 100 - phase) / 50;
  for (let i = 0; i <= length / 2; i++) {
    const angle =
      i === 0 || i === length / 2
        ? 0
        : ((fraction * 2 * i) / length) * changes +
          (1 - fraction) * (-imaginary[i]! + wraps[i]!) -
          wraps[i]!;
    const magnitude = Math.exp(real[i]!);
    real[i] = magnitude * Math.cos(angle);
    imaginary[i] = -magnitude * Math.sin(angle);
    if (i > 0 && i < length / 2) {
      real[length - i] = real[i]!;
      imaginary[length - i] = -imaginary[i]!;
    }
  }
  transform(real, imaginary, true);
  // Align on the largest step response, then choose its adjacent impulse peak.
  let peak = 0,
    sum = 0,
    maximum = 0;
  for (let i = 0; i <= Math.round(changes / Math.PI); i++) {
    sum += real[i]!;
    if (Math.abs(sum) > maximum) {
      maximum = Math.abs(sum);
      peak = i;
    }
  }
  while (
    peak > 0 &&
    Math.abs(real[peak - 1]!) > Math.abs(real[peak]!) &&
    real[peak - 1]! * real[peak]! > 0
  )
    peak--;
  const before =
    fraction === 0 ? peak : Math.round((0.997 - (2 - fraction) * 0.22) * filter.length) & ~3;
  const after =
    fraction === 0
      ? filter.length - peak - 1
      : (Math.round((0.997 - fraction * 0.22) * filter.length) + 3) & ~3;
  const size = before + after + 1;
  check(size, 1);
  const start = peak - before;
  const coefficients = memory.allocate(size * 8, () => Float64Array.from(
    { length: size },
    (_, i) => real[(start + (phase > 50 ? size - 1 - i : i) + length) % length]!
  ));
  memory.free([real, imaginary, wraps]);
  return { coefficients, peak: phase > 50 ? after : before };
}
