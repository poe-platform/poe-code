/** Hash the exact binary rational modulo 2^31 - 1. Powers of two repeat
 * every 31 bits, including for subnormal and fractional seeds. */
function seedHash(value: number): number {
  if (Number.isNaN(value)) return 0;
  if (!Number.isFinite(value)) return value < 0 ? -314159 : 314159;
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setFloat64(0, value);
  const bits = bytes.getBigUint64(0), exponent = Number((bits >> 52n) & 2047n);
  const mantissa = (bits & 0xfffffffffffffn) | (exponent ? 0x10000000000000n : 0n);
  const shift = ((exponent ? exponent - 1075 : -1074) % 31 + 31) % 31;
  const hash = Number((mantissa << BigInt(shift)) % 2147483647n);
  return value < 0 ? -hash : hash;
}

/** MT19937, with two 32-bit draws per canonical double, low word first. */
export function randomNumbers(minimum: number, maximum: number, count: number, seed: number): number[] {
  const state = new Uint32Array(624);
  state[0] = seedHash(seed);
  for (let i = 1; i < state.length; i++) {
    const previous = state[i - 1]!;
    state[i] = Math.imul(1812433253, previous ^ (previous >>> 30)) + i;
  }
  let index = state.length;
  const next = (): number => {
    if (index === state.length) {
      for (let i = 0; i < state.length; i++) {
        const combined = (state[i]! & 0x80000000) | (state[(i + 1) % 624]! & 0x7fffffff);
        state[i] = state[(i + 397) % 624]! ^ (combined >>> 1) ^ ((combined & 1) ? 0x9908b0df : 0);
      }
      index = 0;
    }
    let value = state[index++]!;
    value ^= value >>> 11;
    value ^= (value << 7) & 0x9d2c5680;
    value ^= (value << 15) & 0xefc60000;
    return (value ^ (value >>> 18)) >>> 0;
  };
  const result: number[] = [];
  for (let i = 0; i < count; i++) {
    const low = next(), high = next();
    const unit = Math.min((low + high * 4294967296) / 18446744073709551616, 1 - Number.EPSILON / 2);
    result.push(minimum + (maximum - minimum) * unit);
  }
  return result;
}
