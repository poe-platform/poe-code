export function bessel(x: number): number {
  let sum = 1,
    term = 1;
  for (let k = 1; k < 32; k++) {
    term *= (x * x) / (4 * k * k);
    sum += term;
    if (term < sum * Number.EPSILON) break;
  }
  return sum;
}

export function kaiserBeta(attenuation: number, transition: number, cutoff: number): number {
  // SoX's high-rejection Kaiser fit, indexed by transition-width octaves.
  const fits = [
    [-6.784957e-10, 1.02856e-5, 0.1087556, -0.8978365],
    [-6.897885e-10, 1.027433e-5, 0.10876, -0.8974658],
    [-1.000683e-9, 1.030092e-5, 0.1087677, -0.8977898],
    [-3.654474e-10, 1.040631e-5, 0.1087085, -0.8917766],
    [8.106988e-9, 6.983091e-6, 0.1091387, -0.9022048],
    [9.519571e-9, 7.272678e-6, 0.1090068, -0.8890768],
    [-5.626821e-9, 1.342186e-5, 0.1083999, -0.8565452],
    [-9.965946e-8, 5.073548e-5, 0.1040967, -0.6822778],
    [1.604808e-7, -5.856462e-5, 0.1185998, -1.24824],
    [-1.511964e-7, 6.363034e-5, 0.1064627, -0.8076665]
  ];
  const octave = Math.log2((transition * 0.5) / cutoff / 0.0005);
  const at = Math.trunc(octave);
  const fitted = (index: number) => {
    const c = fits[Math.max(0, Math.min(fits.length - 1, index))]!;
    return ((c[0]! * attenuation + c[1]!) * attenuation + c[2]!) * attenuation + c[3]!;
  };
  return fitted(at) + (fitted(at + 1) - fitted(at)) * (octave - at);
}
