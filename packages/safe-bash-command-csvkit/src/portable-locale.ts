import type { LocaleServices } from "./contracts.js";
import { Decimal } from "./types/decimal.js";
import { CsvkitBlocked, CsvkitDiagnostic, CsvkitOutputBudgetError } from "./errors.js";

function groupInteger(value: string, grouping: boolean): string {
  if (!grouping) return value;
  const start = value.startsWith("-") ? 1 : 0;
  let result = value.slice(0, start);
  for (let index = start; index < value.length; index++) {
    if (index > start && (value.length - index) % 3 === 0) result += ",";
    result += value[index];
  }
  return result;
}

/** Portable decimal patterns and printf formats; C printf has no grouping. */
export const portableLocale: LocaleServices = Object.freeze<LocaleServices>({
  profile: "C",
  timezone: "UTC",
  formatNumber(value, locale, format, grouping, budget) {
    budget?.step();
    if (format === "#,##0.###") {
      const decimal = Decimal.parse(value);
      if (decimal.special) return decimal.toString();
      let coefficient = decimal.coefficient;
      const shift = decimal.exponent + 3;
      if (shift >= 0) coefficient *= 10n ** BigInt(shift);
      else if (-shift > coefficient.toString().length) coefficient = 0n;
      else {
        const divisor = 10n ** BigInt(-shift);
        const remainder = coefficient % divisor;
        coefficient /= divisor;
        if (remainder * 2n > divisor || remainder * 2n === divisor && coefficient % 2n !== 0n) coefficient++;
      }
      const digits = coefficient.toString().padStart(4, "0");
      const whole = digits.slice(0, -3);
      let fraction = digits.slice(-3);
      while (fraction.endsWith("0")) fraction = fraction.slice(0, -1);
      return (decimal.negative ? "-" : "") + groupInteger(whole, grouping) + (fraction ? "." + fraction : "");
    }
    if (!format.includes("%")) return format;
    // Decimal patterns request grouping explicitly; printf uses the locale.
    if (locale === "C" || locale === "POSIX" || locale.startsWith("C.")) grouping = false;
    if (format === "%s") return value;
    if (format.startsWith("%,")) throw new CsvkitDiagnostic("TypeError: not enough arguments for format string");
    if (format === "%d" || format === "%i") {
      // Admit parsing and coefficient conversion before creating BigInts/text.
      budget?.step(value.length * value.length);
      budget?.retain(value.length * 8);
      const decimal = Decimal.parse(value);
      if (decimal.special) throw new CsvkitBlocked("non-finite integer formatting");
      const digits = decimal.coefficient.toString();
      const point = decimal.coefficient === 0n ? 0 : digits.length + decimal.exponent;
      const integerDigits = Math.max(1, point);
      const sign = decimal.negative && point > 0 ? "-" : "";
      const characters = sign.length + integerDigits + (grouping ? Math.floor((integerDigits - 1) / 3) : 0);
      if (!Number.isSafeInteger(characters) ||
          Math.max(digits.length, integerDigits) > (budget?.limits.maxDecimalDigits ?? Infinity) ||
          Math.abs(decimal.exponent) > (budget?.limits.maxDecimalExponent ?? Infinity))
        throw new CsvkitBlocked("Decimal formatting budget exceeded");
      if (characters > (budget?.limits.maxOutputBytes ?? Infinity)) throw new CsvkitOutputBudgetError();
      // Truncate decimal digits directly; only positive exponents expand output.
      budget?.step(characters * 3);
      budget?.retain(characters * 8);
      const whole = point <= 0 ? "0" : decimal.exponent < 0 ? digits.slice(0, point) : digits + "0".repeat(decimal.exponent);
      return sign + groupInteger(whole, grouping);
    }
    const number = Number(value);
    let width = 0;
    if (format.startsWith("%0") && format.endsWith("f")) {
      const point = format.indexOf(".");
      const widthText = format.slice(1, point);
      let validWidth = point > 1;
      for (const character of widthText) {
        budget?.step();
        if (character < "0" || character > "9") validWidth = false;
      }
      width = Number(widthText);
      if (!validWidth || !Number.isSafeInteger(width)) throw new CsvkitBlocked("invalid decimal format width");
      format = "%" + format.slice(point);
    }
    if (format === "%f" || format === "%e" || format === "%E" || format === "%g") format = "%.6" + format.slice(-1);
    const general = format.endsWith("g");
    const scientific = format.endsWith("e") || format.endsWith("E") || general;
    const precisionText = format.slice(2, -1);
    let precision = Number(precisionText);
    let validPrecision = precisionText.length > 0;
    for (const character of precisionText) {
      budget?.step();
      if (character < "0" || character > "9") validPrecision = false;
    }
    if (!format.startsWith("%.") || (!format.endsWith("f") && !scientific) || !validPrecision ||
        !Number.isSafeInteger(precision))
      throw new CsvkitBlocked("portable locale supports %.Nf, %.Ne, %.NE and %.Ng decimal formatting; bind locale for other formats");
    // Round general formats with N significant digits (zero precision means one).
    if (general) precision = Math.max(1, precision) - 1;
    if (!Number.isFinite(number)) {
      const special = Number.isNaN(number) ? "nan" : number < 0 ? "-inf" : "inf";
      const characters = Math.max(width, special.length);
      if (characters > (budget?.limits.maxOutputBytes ?? Infinity)) throw new CsvkitOutputBudgetError();
      if (width > (budget?.limits.maxDecimalDigits ?? Infinity)) throw new CsvkitBlocked("Decimal formatting budget exceeded");
      budget?.retain(characters * 8);
      budget?.step(characters * 3);
      return special.startsWith("-") ? "-" + special.slice(1).padStart(Math.max(0, width - 1), "0") : special.padStart(width, "0");
    }
    let decimalExponent = number === 0 ? 0 : Math.floor(Math.log10(Math.abs(number)));
    const integerDigits = scientific ? 1 : Math.max(1, decimalExponent + 1);
    const sign = number < 0 || Object.is(number, -0) ? "-" : "";
    const characters = Math.max(width, general ? sign.length + precision + 7 + (grouping ? Math.floor(precision / 3) : 0) : sign.length + integerDigits + (precision ? precision + 1 : 0) +
      (scientific ? 2 + Math.max(2, String(Math.abs(decimalExponent)).length) : grouping ? Math.floor((integerDigits - 1) / 3) : 0));
    // csvstat strips terminal zeroes, including exponent zeroes. Bound only
    // the unavoidable output here; Runtime checks the exact emitted byte count.
    const minimumOutput = general ? sign.length + (number === 0 ? 0 : 1) : scientific ? characters - Math.max(2, String(Math.abs(decimalExponent)).length) :
      precision ? Math.max(sign.length + integerDigits, width - precision - 1) : sign.length;
    if (minimumOutput > (budget?.limits.maxOutputBytes ?? Infinity)) throw new CsvkitOutputBudgetError();
    // Admit expansion before constructing powers, BigInts or padded output.
    const expandedDigits = Math.max(integerDigits + precision, width - sign.length - (precision ? 1 : 0));
    const expansion = scientific ? Math.max(Math.abs(precision - decimalExponent), Math.abs(decimalExponent)) : precision;
    if (!Number.isSafeInteger(expandedDigits) || !Number.isSafeInteger(characters) ||
        expandedDigits > (budget?.limits.maxDecimalDigits ?? Infinity) ||
        expansion > (budget?.limits.maxDecimalExponent ?? Infinity))
      throw new CsvkitBlocked("Decimal formatting budget exceeded");
    if (budget) {
      // Reserve coefficient/padding, grouped text and the result in UTF-16,
      // plus the binary64 ratio, decimal power, products, quotient and remainder.
      const bigintBytes = Math.ceil((1075 + Math.ceil((expansion + 1) * Math.log2(10))) / 8);
      budget.retain(characters * 8 + bigintBytes * 6 + 8);
      // Charge before native exponentiation and conversion. Bulk charging also
      // denies huge precisions without iterating once per requested digit.
      const workDigits = Math.max(integerDigits + precision, expansion + 1);
      budget.step(workDigits * workDigits + characters * 3);
    }
    const bytes = new DataView(new ArrayBuffer(8));
    bytes.setFloat64(0, Math.abs(number));
    const bits = bytes.getBigUint64(0);
    const encodedExponent = Number(bits >> 52n);
    const significand = (bits & ((1n << 52n) - 1n)) + (encodedExponent ? 1n << 52n : 0n);
    const exponent = encodedExponent ? encodedExponent - 1075 : -1074;
    let numerator = exponent >= 0 ? significand << BigInt(exponent) : significand;
    let denominator = exponent < 0 ? 1n << BigInt(-exponent) : 1n;
    if (scientific && significand !== 0n) {
      // log10 can round across a power of ten. Compare the exact binary64 ratio.
      const power = 10n ** BigInt(Math.abs(decimalExponent));
      const below = decimalExponent >= 0 ? numerator < denominator * power : numerator * power < denominator;
      if (below) decimalExponent--;
      else if (decimalExponent >= 0 ? numerator >= denominator * power * 10n : numerator * power >= denominator * 10n) decimalExponent++;
    }
    const shift = scientific ? precision - decimalExponent : precision;
    if (Math.abs(shift) > (budget?.limits.maxDecimalExponent ?? Infinity)) throw new CsvkitBlocked("Decimal formatting budget exceeded");
    if (shift >= 0) numerator *= 10n ** BigInt(shift);
    else denominator *= 10n ** BigInt(-shift);
    let scaled = numerator / denominator;
    const remainder = numerator % denominator;
    if (remainder * 2n > denominator || remainder * 2n === denominator && scaled % 2n !== 0n) scaled++;
    let digits = scaled.toString().padStart(precision + 1, "0");
    if (scientific) {
      if (digits.length > precision + 1) { digits = digits.slice(0, -1); decimalExponent++; }
      if (general) {
        let end = digits.length;
        while (end > 1 && digits[end - 1] === "0") end--;
        digits = digits.slice(0, end);
        // Select notation after rounding, since a carry can change the exponent.
        if (decimalExponent >= -4 && decimalExponent <= precision) {
          const point = decimalExponent + 1;
          if (point <= 0) return sign + "0." + "0".repeat(-point) + digits;
          const whole = groupInteger(digits.slice(0, point).padEnd(point, "0"), grouping);
          return sign + whole + (digits.length > point ? "." + digits.slice(point) : "");
        }
      }
      return sign + digits[0] + (digits.length > 1 ? "." + digits.slice(1) : "") +
        (format.endsWith("E") ? "E" : "e") + (decimalExponent < 0 ? "-" : "+") + String(Math.abs(decimalExponent)).padStart(2, "0");
    }
    const fixed = precision ? groupInteger(digits.slice(0, -precision), grouping) + "." + digits.slice(-precision) : groupInteger(digits, grouping);
    return sign + fixed.padStart(Math.max(0, width - sign.length), "0");
  }
});
