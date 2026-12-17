export type DurationResult =
  | { readonly kind: "value"; readonly milliseconds: number }
  | { readonly kind: "invalid" }
  | { readonly kind: "overflow" };

function multiplier(code: number): number | undefined {
  if (code === 115) return 1000;
  if (code === 109) return 60000;
  if (code === 104) return 3600000;
  if (code === 100) return 86400000;
  return undefined;
}

export function parseDuration(token: string, locale = "C"): DurationResult {
  const language = locale.split(".")[0]!.split("@")[0]!.replaceAll("_", "-");
  if (language !== "C" && language !== "POSIX") {
    try {
      if (Intl.NumberFormat.supportedLocalesOf(language).length) {
        const decimal = new Intl.NumberFormat(language, { numberingSystem: "latn" })
          .formatToParts(1.5).find(part => part.type === "decimal")!.value;
        token = token.replace(decimal, ".");
      }
    } catch { /* Invalid or unsupported locales retain the C decimal point. */ }
  }
  const end = token.length;
  let index = 0;
  while (index < end && (token[index] === " " || (token.charCodeAt(index) >= 9 && token.charCodeAt(index) <= 13))) index++;
  const negative = token[index] === "-";
  if (negative || token[index] === "+") index++;
  if (token.slice(index, index + 3).toLowerCase() === "inf") {
    index += 3;
    if (token.slice(index, index + 5).toLowerCase() === "inity") index += 5;
    if (negative || (index !== end && (multiplier(token.charCodeAt(index)) === undefined || index + 1 !== end))) return { kind: "invalid" };
    return { kind: "value", milliseconds: Infinity };
  }
  const hexadecimal = token[index] === "0" && (token[index + 1] === "x" || token[index + 1] === "X");
  if (hexadecimal) index += 2;
  const radix = hexadecimal ? 16 : 10;
  let digits = "";
  let fractionalDigits = 0;
  let sawPoint = false;
  while (index < end) {
    const character = token[index]!;
    if (character === "." && !sawPoint) {
      sawPoint = true;
      index++;
      continue;
    }
    const code = character.toLowerCase().charCodeAt(0);
    const digit = code >= 48 && code <= 57 ? code - 48 : code >= 97 && code <= 102 ? code - 87 : radix;
    if (digit >= radix) break;
    digits += character;
    if (sawPoint) fractionalDigits++;
    index++;
  }
  if (digits.length === 0) return { kind: "invalid" };
  let exponent = 0;
  const exponentMarker = hexadecimal ? "p" : "e";
  // Saturation bounds arithmetic to the operand size, including fractional scale.
  const exponentLimit = token.length * 4 + 1100;
  if (token[index]?.toLowerCase() === exponentMarker) {
    index++;
    const exponentNegative = token[index] === "-";
    if (exponentNegative || token[index] === "+") index++;
    const start = index;
    while (index < end && token.charCodeAt(index) >= 48 && token.charCodeAt(index) <= 57) {
      exponent = Math.min(exponentLimit, exponent * 10 + token.charCodeAt(index) - 48);
      index++;
    }
    if (index === start) return { kind: "invalid" };
    if (exponentNegative) exponent = -exponent;
  }
  const suffixMultiplier = multiplier(token.charCodeAt(index));
  if (index !== end && (suffixMultiplier === undefined || index + 1 !== end)) return { kind: "invalid" };
  const scale = exponent - fractionalDigits * (hexadecimal ? 4 : 1);
  let seconds: number;
  if (hexadecimal) {
    const significand = BigInt("0x" + digits);
    const bits = significand.toString(2).length;
    if (significand === 0n || bits + scale < -1074) seconds = 0;
    else if (bits + scale > 1024) seconds = Infinity;
    else if (scale >= 0) seconds = Number(significand << BigInt(scale));
    // Exact decimal expansion lets Number round once, including subnormals.
    else seconds = Number(`${significand * 5n ** BigInt(-scale)}e${scale}`);
  } else {
    seconds = Number(`${digits}e${scale}`);
  }
  if (seconds === 0) return { kind: "value", milliseconds: 0 };
  if (negative) return { kind: "invalid" };
  if (seconds === Infinity) return { kind: "value", milliseconds: Infinity };
  // Preserve fractional milliseconds. Finite operands still use bounded timer
  // chunks when unit conversion exceeds the floating-point range.
  return { kind: "value", milliseconds: Math.min(Number.MAX_VALUE, seconds * (suffixMultiplier ?? 1000)) };
}
