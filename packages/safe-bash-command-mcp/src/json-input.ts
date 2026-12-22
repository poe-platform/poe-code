// Compare decimal values without expanding exponents or treating insignificant
// zeros as precision loss. JSON.parse has already validated the token grammar.
function decimalValue(token: string, checkBudget?: () => void): string {
  const [mantissa, exponent = "0"] = token.toLowerCase().split("e");
  const negative = mantissa!.startsWith("-");
  const unsigned = negative ? mantissa!.slice(1) : mantissa!;
  const point = unsigned.indexOf(".");
  const digits = unsigned.replace(".", "");
  let first = 0;
  while (digits[first] === "0") { if (first % 1024 === 0) checkBudget?.(); first++; }
  if (first === digits.length) return "0";
  let end = digits.length;
  while (digits[end - 1] === "0") { if (end % 1024 === 0) checkBudget?.(); end--; }
  const scale = Number(exponent) - (point < 0 ? 0 : digits.length - point) + digits.length - end;
  return `${negative ? "-" : ""}${digits.slice(first, end)}e${scale}`;
}

/** Parse JSON while rejecting numeric tokens that native JSON.parse would destroy. */
export function parseArgumentJson(input: string, checkBudget?: () => void): unknown {
  checkBudget?.();
  const value: unknown = JSON.parse(input);
  let quoted = false;
  for (let index = 0; index < input.length; index++) {
    if (index % 1024 <= 1) checkBudget?.();
    const char = input[index]!;
    if (quoted) {
      if (char === "\\") index++;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char !== "-" && (char < "0" || char > "9")) continue;
    const start = index;
    let integer = true;
    while (index + 1 < input.length) {
      if (index % 1024 <= 1) checkBudget?.();
      const next = input[index + 1]!;
      if (next >= "0" && next <= "9") index++;
      else if (".eE+-".includes(next)) { integer = false; index++; }
      else break;
    }
    // JSON.parse validated the syntax. Every integer with at most 15 digits is exact.
    if (integer && index - start < (char === "-" ? 16 : 15)) continue;
    const token = input.slice(start, index + 1);
    const number = Number(token);
    if (!Number.isFinite(number)) throw new Error("JSON number must be finite");
    // Retain the exact integer check, including integers written with decimals
    // or exponents. Fractions must retain their decimal value when serialized.
    const represented = Number.isInteger(number) ? BigInt(number).toString() : String(number);
    if (decimalValue(token, checkBudget) !== decimalValue(represented, checkBudget))
      throw new Error("JSON number loses precision; supply a schema-declared string for an exact value");
  }
  return value;
}
