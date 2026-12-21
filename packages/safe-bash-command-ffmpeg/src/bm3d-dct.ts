import { dialogueSpectrum, inverseRealSpectrum } from "./audio-dialogue-fft.js";

// DCT-II / DCT-III through a real Fourier transform. Keep the folding and
// rotations in single precision, as well as the FFT butterflies: rounding only
// the final cosine sum moves samples across the byte quantization boundary.
export function bm3dDct(input: Float32Array, output: Float32Array, length: number, inverse: boolean,
  real: Float64Array, imaginary: Float64Array, cosine: Float32Array, rotation: Float32Array): void {
  const f = Math.fround, half = length / 2;
  if (!inverse) {
    for (let i = 0; i < half; i++) {
      const a = input[i]!, b = input[length - 1 - i]!;
      const average = f(f(a + b) * 0.5), difference = f(f(a - b) * rotation[length - 2 * i - 1]!);
      real[i] = f(average + difference); real[length - 1 - i] = f(average - difference);
    }
    if (length === 4) {
      const even = f(real[0]! + real[2]!), odd = f(real[1]! + real[3]!);
      imaginary[0] = 0; imaginary[1] = f(real[3]! - real[1]!); imaginary[2] = 0;
      real[1] = f(real[0]! - real[2]!); real[0] = f(even + odd); real[2] = f(even - odd);
    } else dialogueSpectrum(real, imaginary, cosine);
    let next = real[half]!;
    for (let i = length - 2; i > 0; i -= 2) {
      const a = f(2 * rotation[length - i]!), b = f(2 * rotation[i]!);
      const r = real[i / 2]!, im = imaginary[i / 2]!;
      output[i] = f(f(a * im) + f(b * r));
      output[i + 1] = next;
      next = f(next + f(f(a * r) - f(b * im)));
    }
    output[0] = f(2 * real[0]!); output[1] = next;
  } else {
    real[0] = input[0]!; imaginary[0] = 0;
    real[half] = f(2 * input[length - 1]!); imaginary[half] = 0;
    for (let i = length - 2; i >= 2; i -= 2) {
      const difference = f(input[i - 1]! - input[i + 1]!);
      const a = rotation[length - i]!, b = rotation[i]!;
      real[i / 2] = f(f(a * difference) + f(b * input[i]!));
      imaginary[i / 2] = f(f(a * input[i]!) - f(b * difference));
    }
    if (length === 4) {
      const sum = f(real[0]! + real[2]!), difference = f(real[0]! - real[2]!);
      const r = f(2 * real[1]!), im = f(2 * imaginary[1]!);
      real[0] = f(sum + r); real[2] = f(sum - r);
      real[1] = f(difference - im); real[3] = f(difference + im);
    } else inverseRealSpectrum(real, imaginary, cosine);
    const scale = 1 / (4 * length);
    for (let i = 0; i < half; i++) {
      const a = f(real[i]! * scale), b = f(real[length - 1 - i]! * scale);
      const sum = f(a + b);
      const difference = f(f(a - b) * rotation[2 * length + i]!);
      output[i] = f(sum + difference); output[length - 1 - i] = f(sum - difference);
    }
  }
}
