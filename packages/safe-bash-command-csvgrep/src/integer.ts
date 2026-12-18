import { CsvBudget, CsvError } from "safe-bash-csv-engine";
import { pythonWhitespace } from "./match.js";

// Unicode 16.0 Nd block starts, matching Python 3.14; each block contains ten digits.
const decimalZeroes = [
  48, 1632, 1776, 1984, 2406, 2534, 2662, 2790, 2918, 3046, 3174, 3302, 3430, 3558,
  3664, 3792, 3872, 4160, 4240, 6112, 6160, 6470, 6608, 6784, 6800, 6992, 7088, 7232,
  7248, 42528, 43216, 43264, 43472, 43504, 43600, 44016, 65296, 66720, 68912, 68928,
  69734, 69872, 69942, 70096, 70384, 70736, 70864, 71248, 71360, 71376, 71386, 71472,
  71904, 72016, 72688, 72784, 73040, 73120, 73552, 90416, 92768, 92864, 93008, 93552,
  118000, 120782, 120792, 120802, 120812, 120822, 123200, 123632, 124144, 124401, 125264, 130032
];
export function decimalDigit(code: number, budget: CsvBudget): number {
  if (code >= 48 && code <= 57) return code - 48;
  let low = 0, high = decimalZeroes.length;
  while (low < high) {
    budget.charge('work', 1);
    const middle = (low + high) >>> 1, zero = decimalZeroes[middle]!;
    if (code < zero) high = middle;
    else if (code >= zero + 10) low = middle + 1;
    else return code - zero;
  }
  return -1;
}

export function parsePythonInteger(value: string, budget: CsvBudget, errorMessage: string): number {
  // Charge the entire scan before trimming or converting; no normalized copy is needed.
  budget.charge("work", value.length);
  let start = 0, end = value.length;
  // int() excludes the ASCII information separators accepted by str.isspace().
  const whitespace = (code: number): boolean =>
    pythonWhitespace(code) && !(code >= 28 && code <= 31);
  while (start < end && whitespace(value.charCodeAt(start))) start++;
  while (end > start && whitespace(value.charCodeAt(end - 1))) end--;
  let sign = 1;
  if (value[start] === "+" || value[start] === "-") {
    if (value[start] === "-") sign = -1;
    start++;
  }
  let result = 0, digit = false;
  for (let at = start; at < end; at++) {
    const code = value.codePointAt(at)!;
    if (code === 95 && digit && at + 1 < end) {
      digit = false;
      continue;
    }
    const number = decimalDigit(code, budget);
    if (number < 0) throw new CsvError("ARGUMENT", errorMessage);
    if (code > 0xffff) at++;
    result = result * 10 + number;
    if (!Number.isSafeInteger(result)) throw new CsvError("ARGUMENT", errorMessage);
    digit = true;
  }
  if (!digit) throw new CsvError("ARGUMENT", errorMessage);
  return sign * result;
}
