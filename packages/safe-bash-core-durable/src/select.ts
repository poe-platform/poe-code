import { valueBytes, joinValues, type Value } from './value.js';

export function selectValue(reply: Value, values: readonly Value[]): Value {
  if (typeof reply !== 'string') return '';
  let start = 0, end = reply.length;
  while (start < end && ' \t\r\n\v\f'.includes(reply[start]!)) start++;
  while (end > start && ' \t'.includes(reply[end - 1]!)) end--;
  if (reply[start] === '+') start++;
  if (start === end) return '';
  let index = 0;
  for (let cursor = start; cursor < end; cursor++) {
    const digit = reply.charCodeAt(cursor) - 48;
    if (digit < 0 || digit > 9 || index > values.length) return '';
    index = index * 10 + digit;
  }
  return index > 0 && index <= values.length ? values[index - 1]! : '';
}

export function selectMenu(values: readonly Value[], columns: Value | undefined, byteLocale: boolean, work: (amount: number) => void): Value[] {
  let maximum = 0;
  const widths = values.map(value => {
    const bytes = valueBytes(value); work(bytes.length + 1);
    let width = 0;
    if (typeof value === 'string') for (const character of value) {
      const point = character.codePointAt(0)!;
      if (byteLocale && point >= 128) { width = 0; break; }
      if (point < 32 || point === 127) { width = bytes.length; break; }
      if (/[\p{Mn}\p{Me}\p{Cf}]/u.test(character)) continue;
      width += point >= 0x1100 && (point <= 0x115f || point === 0x2329 || point === 0x232a || point >= 0x2e80 && point <= 0xa4cf && point !== 0x303f || point >= 0xac00 && point <= 0xd7a3 || point >= 0xf900 && point <= 0xfaff || point >= 0xfe10 && point <= 0xfe19 || point >= 0xfe30 && point <= 0xfe6f || point >= 0xff00 && point <= 0xff60 || point >= 0xffe0 && point <= 0xffe6 || point >= 0x1f300 && point <= 0x1faff || point >= 0x20000 && point <= 0x3fffd) ? 2 : 1;
    }
    maximum = Math.max(maximum, width);
    return width;
  });
  let screen = columns === undefined || columns.length === 0 ? 80 : 0;
  if (typeof columns === 'string' && columns.length) {
    work(columns.length);
    let index = 0;
    while (' \t\r\n\v\f'.includes(columns[index] ?? '\0')) index++;
    const negative = columns[index] === '-';
    if (negative || columns[index] === '+') index++;
    let number = 0n;
    while (index < columns.length && columns[index]! >= '0' && columns[index]! <= '9') {
      number = number * 10n + BigInt(columns[index++]!);
      if (number > 9223372036854775807n) { number = negative ? 9223372036854775808n : 9223372036854775807n; break; }
    }
    screen = Number(BigInt.asIntN(32, negative ? -number : number));
  }
  if (screen <= 0) screen = 80;
  const digits = String(values.length).length, cell = maximum + digits + 4;
  let count = Math.ceil(values.length / Math.max(1, Math.floor(screen / cell)));
  if (count === 1) count = values.length;
  const rows: Value[] = [];
  for (let row = 0; row < count; row++) {
    const parts: Value[] = []; let position = 0;
    for (let index = row; index < values.length; index += count) {
      const size = position ? digits : String(count).length;
      const label = String(index + 1).padStart(size) + ') ';
      work(label.length + 1); parts.push(label, values[index]!);
      if (index + count < values.length) {
        let cursor = position + size + 2 + widths[index]!;
        const end = position + cell;
        while (cursor < end) {
          work(1);
          if (Math.floor(end / 8) > Math.floor(cursor / 8)) { parts.push('\t'); cursor += 8 - cursor % 8; }
          else { parts.push(' '); cursor++; }
        }
        position += cell;
      }
    }
    parts.push('\n'); rows.push(joinValues(parts));
  }
  return rows;
}
