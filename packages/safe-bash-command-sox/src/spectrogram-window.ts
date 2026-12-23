import { bessel, kaiserBeta } from "./kaiser.js";

export const spectrogramWindows = ["Hann", "Hamming", "Bartlett", "Rectangular", "Kaiser", "Dolph"] as const;
type Window = typeof spectrogramWindows[number];

// Fill the available part of SoX's N+1 point window. The final point lies
// outside the N-point transform unless the window is truncated at EOF.
export function fillSpectrogramWindow(
  window: Float64Array, kind: Window, span: number, offset: number, adjustment: number, attenuation: number,
  charge: (work: number) => void, signal?: AbortSignal
): number {
  signal?.throwIfAborted();
  charge(kind === "Dolph" ? (span + 1) ** 2 * 8 : (span + 1) * (kind === "Kaiser" ? 256 : 8));
  window.fill(0);
  if (!span) return 0;
  if (kind === "Dolph") {
    const beta = Math.cosh(Math.acosh(10 ** ((attenuation * (1.005 + adjustment / 50) + 6) / 20)) / span);
    const c = 1 - 1 / (beta * beta);
    let normalization = 0;
    for (let i = Math.floor(span / 2); i >= 0; i--) {
      signal?.throwIfAborted();
      charge(0);
      let sum = i ? 0 : 1, previous = 1, term = 1;
      for (let j = 1; j <= i && sum !== previous; j++) {
        previous = sum;
        term *= c * (span + 1 - i - j) / j;
        sum += term;
        term *= (i - j) / j;
      }
      sum /= span - i;
      normalization ||= sum;
      const value = sum / normalization;
      if (offset + i < window.length) window[offset + i] = value;
      if (offset + span - i < window.length) window[offset + span - i] = value;
    }
  } else {
    const beta = kind === "Kaiser" ? kaiserBeta(attenuation * (1.1 + adjustment / 50), .2, 1) : 0;
    const normalization = kind === "Kaiser" ? bessel(beta) : 1;
    for (let i = 0; i <= span && offset + i < window.length; i++) {
      const phase = 2 * Math.PI * i / span;
      window[offset + i] = kind === "Hann" ? .5 - .5 * Math.cos(phase) :
        kind === "Hamming" ? .53836 - .46164 * Math.cos(phase) :
        kind === "Bartlett" ? 2 / span * (span / 2 - Math.abs(i - span / 2)) :
        kind === "Kaiser" ? bessel(beta * Math.sqrt(1 - (2 * i / span - 1) ** 2)) / normalization : 1;
    }
  }
  let sum = 0;
  for (const value of window) sum += value;
  return sum;
}
