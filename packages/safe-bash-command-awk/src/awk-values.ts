import { decodeBytes, latin1Bytes } from "safe-bash-io-engine/byte-encoding";
import { parseNumber, formatNumber, formatFields } from "./float.js";
import { ProgramError,type Budget } from "safe-bash-io-engine/commands/text-programs/shared";

export type Scalar = { readonly kind: "number"; readonly number: number }
  | { readonly kind: "string"; readonly text: string }
  | { readonly kind: "numeric"; readonly text: string; readonly number: number }
  | { readonly kind: "unset" };
export class AwkArray { constructor(readonly entries = new Map<string, Value>()) {} }
export type Value = Scalar | AwkArray;
export const unset: Scalar = Object.freeze({ kind: "unset" });
const SMALL_NUMERICS: readonly Scalar[] = Array.from({ length: 4098 }, (_, i) => Object.freeze({ kind: "number" as const, number: i - 1 }));
const SMALL_NUMERIC_STRINGS: readonly { readonly kind: "numeric"; readonly text: string; readonly number: number }[] = Array.from({ length: 4096 }, (_, i) => Object.freeze({ kind: "numeric" as const, text: String(i), number: i }));
const EMPTY_STRING_SCALAR: Scalar = Object.freeze({ kind: "string", text: "" });
export const SCALAR_ZERO: Scalar = SMALL_NUMERICS[1]!;
export const SCALAR_ONE: Scalar = SMALL_NUMERICS[2]!;

export const numeric = (n: number): Scalar =>
  (n | 0) === n && n >= -1 && n <= 4096 && (n !== 0 || !Object.is(n, -0))
    ? SMALL_NUMERICS[n + 1]!
    : Number.isNaN(n) ? { kind: "number", get number() { return n; } } : { kind: "number", number: n };
export const string = (text: string): Scalar => {
  if (text.length === 0) return EMPTY_STRING_SCALAR;
  // Detach short slices from their input record without retaining tenant data.
  if (text.length <= 16) {
    const codes = new Array<number>(text.length);
    for (let i = 0; i < text.length; i++) codes[i] = text.charCodeAt(i);
    text = Reflect.apply(String.fromCharCode, undefined, codes);
  }
  return { kind: "string", text };
};

export function inputValue(text: string, start = 0, end = text.length): Scalar {
  const len = end - start;
  if (len <= 0) return EMPTY_STRING_SCALAR;
  const first = text.charCodeAt(start);
  if (first >= 48 && first <= 57 && len <= 15) {
    let num = first - 48;
    let allDigits = true;
    for (let i = start + 1; i < end; i++) {
      const c = text.charCodeAt(i);
      if (c < 48 || c > 57) {
        allDigits = false;
        break;
      }
      num = num * 10 + (c - 48);
    }
    if (allDigits) {
      if (num < 4096 && (len === 1 || first !== 48)) return SMALL_NUMERIC_STRINGS[num]!;
      return { kind: "numeric", text: text.slice(start, end), number: num };
    }
  }
  const source = text.slice(start, end);
  if (first > 57 || (first < 48 && first !== 32 && (first < 9 || first > 13) && first !== 43 && first !== 45 && first !== 46)) {
    return string(source);
  }
  const parsed = parseNumber(source);
  if (!parsed.numeric) return string(source);
  // V8 can canonicalize NaNs in double object fields, discarding their sign.
  return Number.isNaN(parsed.number)
    ? { kind: "numeric", text: source, get number() { return parsed.number; } }
    : { kind: "numeric", text: source, number: parsed.number };
}

export const inputValueFromSlice = inputValue;

export function scalar(value: Value): Scalar {
  if (value instanceof AwkArray) throw new ProgramError("array used in scalar context");
  return value;
}

export function number(value: Scalar): number {
  if (value.kind === "unset") return 0;
  if (value.kind === "number" || value.kind === "numeric") return value.number;
  if (value.text.length === 0 || value.text.charCodeAt(0) > 57) return 0;
  return parseNumber(value.text).number;
}

export function truth(value: Scalar): boolean {
  return value.kind === "unset" ? false : value.kind === "number" || value.kind === "numeric" ? value.number !== 0 : value.text !== "";
}

export function validateFormat(format: string): void {
  const fields = formatFields(format);
  while (!fields.next().done) { /* Parsing validates each field. */ }
}

export function formatted(format: string, values: readonly Scalar[], text: (value: Scalar) => string, budget?: Budget): string {
  budget?.step(format.length);
  let result = "";
  let argument = 0;
  const limit = budget?.maxBufferBytes ?? Infinity;
  const admit = (length: number): void => {
    budget?.step(0);
    if (length > limit - result.length) throw new ProgramError("text buffer limit exceeded");
    budget?.step(length);
  };
  const amountOf = (value: Scalar): number => {
    // Numeric scalars already own a parsed number; strings require a prefix scan.
    budget?.step(value.kind === "string" ? value.text.length : 0);
    return number(value);
  };
  const take = (position?: number) => { const value = values[position ? position - 1 : argument++]; if (value === undefined) throw new ProgramError("not enough arguments for format"); return value; };
  let offset = 0;
  for (const match of formatFields(format)) {
    const literal = format.slice(offset, match.start);
    admit(literal.length);
    result += literal;
    offset = match.end;
    if (match.conversion === "%") { admit(1); result += "%"; continue; }
    let flags = match.flags;
    let width = match.width === "*" ? Math.trunc(amountOf(take(match.widthPosition))) : match.width;
    let precision = match.precision === "*" ? Math.trunc(amountOf(take(match.precisionPosition))) : match.precision;
    if (width < 0) { flags += "-"; width = -width; }
    if (precision !== undefined && precision < 0) precision = undefined;
    const conversion = match.conversion;
    if (!Number.isSafeInteger(width) || precision !== undefined && (!Number.isSafeInteger(precision))) throw new ProgramError("excessive format width or precision");
    const value = take(match.position);
    let part: string;
    if (conversion === "s") {
      const source = text(value);
      admit(Math.min(source.length, precision ?? source.length));
      part = source.slice(0, precision);
    } else if (conversion === "c") {
      admit(1);
      part = value.kind === "string" ? value.text[0] ?? "\0" : String.fromCharCode(Math.trunc(amountOf(value)) & 255);
    } else {
      const amount = amountOf(value);
      budget?.step(1 + (Number.isFinite(amount) && "fFeEgGaA".includes(conversion) ? precision ?? 6 : 0));
      part = formatNumber(amount, precision, conversion, flags, width, admit);
      result += part;
      continue;
    }
    admit(Math.max(part.length, width));
    if (flags.includes("-")) part = part.padEnd(width, " ");
    else part = part.padStart(width, " ");
    admit(part.length);
    result += part;
  }
  const literal = format.slice(offset);
  admit(literal.length);
  result += literal;
  return result;
}

export function text(value: Scalar, format = "%.6g", budget?: Budget): string {
  if (value.kind === "unset") return "";
  if (value.kind !== "number") return value.text;
  if (Number.isInteger(value.number)) {
    budget?.step(0);
    const n = value.number;
    const result = (n | 0) === n && n >= 0 && n < 4096 ? SMALL_NUMERIC_STRINGS[n]!.text : Number.isSafeInteger(n) ? String(n) : formatNumber(n, undefined, "d", "", 0, () => {});
    budget?.check(result);
    budget?.step(result.length);
    return result;
  }
  return formatted(Number.isFinite(value.number) ? format : "%.6g", [value], argument => String(number(argument)), budget);
}

export function compare(left: Scalar, right: Scalar, format: string, budget?: Budget, ignoreCase = false): number {
  if (left.kind !== "string" && right.kind !== "string") {
    const first = number(left); const second = number(right);
    return first < second ? -1 : first > second ? 1 : first === second ? 0 : NaN;
  }
  let first = text(left, format, budget), second = text(right, format, budget);
  if (ignoreCase) {
    budget?.step(first.length + second.length);
    first = decodeBytes(latin1Bytes(first), "utf8").toLowerCase();
    second = decodeBytes(latin1Bytes(second), "utf8").toLowerCase();
  }
  return first < second ? -1 : first > second ? 1 : 0;
}
