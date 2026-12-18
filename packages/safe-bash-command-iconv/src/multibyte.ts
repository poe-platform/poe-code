import { gbk, gb18030, big5, euckr, gb18030Ranges } from "./extended-tables.js";

export const multibyteTables = { gbk, gb18030, big5, euckr };
export type MultibyteEncoding = keyof typeof multibyteTables;
const unicodeRanges = [...gb18030Ranges].sort((a, b) => a[1] - b[1]);

function rangeValue(value: number, byUnicode: boolean): number | undefined {
  const ranges = byUnicode ? unicodeRanges : gb18030Ranges;
  const column = byUnicode ? 1 : 0;
  let low = 0, high = ranges.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (ranges[mid]![column] <= value) low = mid + 1;
    else high = mid;
  }
  const range = ranges[low - 1];
  return range && value < range[column] + range[2] ? range[1 - column]! + value - range[column] : undefined;
}

export function decodeMultibyte(input: Uint8Array, offset: number, encoding: MultibyteEncoding) {
  const first = input[offset]!;
  if (first < (encoding === "euckr" ? 0xa0 : encoding === "big5" ? 0x81 : 128)) return { count: 1, value: first };
  if (encoding === "gbk" && first === 0x80) return { count: 1, value: 0x20ac };
  const validLead = encoding === "big5" ? first >= 0xa1 && first <= 0xf9
    : encoding === "euckr" ? first >= 0xa1 : first >= 0x81 && first <= 0xfe;
  if (!validLead) return { count: 1, error: "illegal" as const };
  if (offset + 1 >= input.length) return { count: 0, error: "incomplete" as const };
  const second = input[offset + 1]!;
  if (encoding === "gb18030" && second >= 0x30 && second <= 0x39) {
    if (offset + 2 >= input.length) return { count: 0, error: "incomplete" as const };
    const third = input[offset + 2]!;
    if (third < 0x81 || third > 0xfe) return { count: 1, error: "illegal" as const };
    if (offset + 3 >= input.length) return { count: 0, error: "incomplete" as const };
    const fourth = input[offset + 3]!;
    if (fourth < 0x30 || fourth > 0x39) return { count: 1, error: "illegal" as const };
    const value = rangeValue(((first - 0x81) * 10 + second - 0x30) * 1260 + (third - 0x81) * 10 + fourth - 0x30, false);
    return value === undefined ? { count: 1, error: "illegal" as const } : { count: 4, value };
  }
  const value = second >= 0x40 && second <= 0xfe ? multibyteTables[encoding].charCodeAt((first - 0x81) * 191 + second - 0x40) : 0;
  return value ? { count: 2, value } : { count: 1, error: "illegal" as const };
}

export function encodeGb18030(value: number): number[] | undefined {
  let pointer = rangeValue(value, true);
  if (pointer === undefined) return undefined;
  const fourth = pointer % 10 + 0x30; pointer = Math.floor(pointer / 10);
  const third = pointer % 126 + 0x81; pointer = Math.floor(pointer / 126);
  return [Math.floor(pointer / 10) + 0x81, pointer % 10 + 0x30, third, fourth];
}
