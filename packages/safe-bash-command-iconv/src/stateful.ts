import { jis0208 } from "./encoding-tables.js";

export interface ShiftState { mode: number; bits: number; carry: number; high: number }
export type ShiftDecoded = { count: number; value?: number; error?: never } | { count: number; error: "illegal" | "incomplete" };
const base64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const direct = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'(),-./:? \t\r\n";
const jisReverse = new Map<number, number>();
for (let index = 0; index < jis0208.length; index++) {
  const value = jis0208.charCodeAt(index);
  if (value && !jisReverse.has(value)) jisReverse.set(value, index);
}

export function decodeShift(input: Uint8Array, offset: number, utf7: boolean, state: ShiftState): ShiftDecoded {
  const first = input[offset]!;
  if (!utf7) {
    if (first === 0x1b) {
      if (offset + 2 >= input.length) return { count: 0, error: "incomplete" };
      const second = input[offset + 1]!, third = input[offset + 2]!;
      if (second === 0x28 && (third === 0x42 || third === 0x4a)) { state.mode = third === 0x42 ? 0 : 1; return { count: 3 }; }
      if (second === 0x24 && (third === 0x40 || third === 0x42)) { state.mode = 2; return { count: 3 }; }
    }
    if (first >= 128) return { count: 1, error: "illegal" };
    if (state.mode !== 2 || first < 0x21 || first === 0x7f) {
      return { count: 1, value: state.mode === 1 && first === 0x5c ? 0xa5 : state.mode === 1 && first === 0x7e ? 0x203e : first };
    }
    if (offset + 1 >= input.length) return { count: 0, error: "incomplete" };
    const second = input[offset + 1]!;
    const value = second >= 0x21 && second <= 0x7e ? jis0208.charCodeAt((first - 0x21) * 94 + second - 0x21) : 0;
    return value ? { count: 2, value } : { count: 1, error: "illegal" };
  }
  if (!state.mode) {
    if (first === 0x2b) {
      if (offset + 1 >= input.length) return { count: 0, error: "incomplete" };
      if (input[offset + 1] === 0x2d) return { count: 2, value: 0x2b };
      state.mode = 1; state.bits = 0; state.carry = 0; state.high = 0;
      return { count: 1 };
    }
    return first >= 0x20 && first <= 0x7d && first !== 0x5c || first === 9 || first === 10 || first === 13
      ? { count: 1, value: first } : { count: 1, error: "illegal" };
  }
  const digit = base64.indexOf(String.fromCharCode(first));
  if (digit < 0) {
    const invalid = state.bits >= 6 || state.carry !== 0 || state.high !== 0;
    state.mode = 0;
    if (invalid) return { count: 1, error: "illegal" };
    return first === 0x2d ? { count: 1 } : decodeShift(input, offset, true, state);
  }
  state.carry = state.carry * 64 + digit;
  state.bits += 6;
  if (state.bits < 16) return { count: 1 };
  state.bits -= 16;
  const word = state.carry >>> state.bits;
  state.carry &= (1 << state.bits) - 1;
  if (state.high) {
    const high = state.high; state.high = 0;
    return word >= 0xdc00 && word <= 0xdfff ? { count: 1, value: 0x10000 + (high - 0xd800) * 1024 + word - 0xdc00 } : { count: 1, error: "illegal" };
  }
  if (word >= 0xd800 && word <= 0xdbff) { state.high = word; return { count: 1 }; }
  return word >= 0xdc00 && word <= 0xdfff ? { count: 1, error: "illegal" } : { count: 1, value: word };
}

export function finishShift(utf7: boolean, state: ShiftState, next?: number): number[] {
  if (!state.mode) return [];
  state.mode = 0;
  if (!utf7) return [0x1b, 0x28, 0x42];
  const result = state.bits ? [base64.charCodeAt(state.carry << (6 - state.bits))] : [];
  if (next === undefined || next === 0x2d || base64.includes(String.fromCodePoint(next))) result.push(0x2d);
  state.bits = 0; state.carry = 0;
  return result;
}

export function encodeShift(value: number, utf7: boolean, state: ShiftState): number[] | undefined {
  if (!utf7) {
    let mode: number, bytes: number[];
    if (value < 128) {
      mode = state.mode === 1 && value >= 0x21 && value !== 0x5c && value !== 0x7e ? 1 : 0;
      bytes = [value];
    } else if (value === 0xa5 || value === 0x203e) { mode = 1; bytes = [value === 0xa5 ? 0x5c : 0x7e]; }
    else {
      const index = jisReverse.get(value);
      if (index === undefined) return undefined;
      mode = 2; bytes = [Math.floor(index / 94) + 0x21, index % 94 + 0x21];
    }
    if (state.mode === mode) return bytes;
    state.mode = mode;
    return [0x1b, mode === 2 ? 0x24 : 0x28, mode === 1 ? 0x4a : 0x42, ...bytes];
  }
  if (direct.includes(String.fromCodePoint(value))) return [...finishShift(true, state, value), value];
  if (value === 0x2b && !state.mode) return [0x2b, 0x2d];
  const result: number[] = [];
  if (!state.mode) { state.mode = 1; result.push(0x2b); }
  const words = value < 0x10000 ? [value] : [0xd800 + ((value - 0x10000) >>> 10), 0xdc00 + (value & 1023)];
  for (const word of words) {
    state.carry = state.carry * 65536 + word;
    state.bits += 16;
    while (state.bits >= 6) { state.bits -= 6; result.push(base64.charCodeAt(state.carry >>> state.bits & 63)); }
    state.carry &= (1 << state.bits) - 1;
  }
  return result;
}
