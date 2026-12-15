import type { FunctionHost } from "./types.js";

/** A probability strictly between zero and one as numerator / 2^bits. */
function binaryFraction(value: number): { numerator: bigint; bits: number } {
  const view = new DataView(new ArrayBuffer(8)); view.setFloat64(0, value);
  const encoded = view.getBigUint64(0), exponent = Number(encoded >> 52n);
  let numerator = (encoded & ((1n << 52n) - 1n)) | (exponent ? 1n << 52n : 0n);
  let bits = exponent ? 1075 - exponent : 1074;
  while ((numerator & 1n) === 0n) { numerator >>= 1n; bits--; }
  return { numerator, bits };
}

/** Exact discrete inversion for small distributions. No rounded CDF or tolerance
 * can distinguish an exact jump from both of its binary64 neighbors reliably. */
export function exactBinomialQuantile(alpha: number, n: number, p: number, lower: boolean, host: FunctionHost): number | undefined {
  if (n === 0 || p === 0) return 0;
  if (p === 1) return n;
  // Bound both the number of terms and each integer's size. Large distributions
  // retain the logarithmic search instead of allocating integers proportional to n.
  if (n > 1024) return undefined;
  const success = binaryFraction(p);
  if (n * success.bits > 65536) return undefined;
  host.tick();
  const denominator = 1n << BigInt(n * success.bits);
  const failure = (1n << BigInt(success.bits)) - success.numerator;
  const probability = binaryFraction(alpha), probabilityDenominator = 1n << BigInt(probability.bits);
  const target = lower ? probability.numerator : probabilityDenominator - probability.numerator;
  // Ceil the exact target onto the CDF's integer lattice, preserving >= at ties.
  const threshold = (target * denominator + probabilityDenominator - 1n) / probabilityDenominator;
  let term = failure ** BigInt(n), cumulative = term;
  for (let k = 0; k < n; k++) {
    host.tick();
    if (cumulative >= threshold) return k;
    // C(n,k+1) P^(k+1) Q^(n-k-1), with the shared 2^(n*bits) denominator.
    term = term * BigInt(n - k) * success.numerator / (BigInt(k + 1) * failure);
    cumulative += term;
  }
  return n;
}
