import { valueBytes, joinValues, validCharacters, type Value } from './value.js';
import { selectCharacterWidth } from './select-width.js';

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
    let width = typeof value !== 'string' && !byteLocale && validCharacters(value) ? bytes.length : 0;
    if (typeof value === 'string') for (const character of value) {
      const point = character.codePointAt(0)!;
      if (byteLocale && point >= 128) { width = 0; break; }
      const columns = selectCharacterWidth(point);
      if (columns < 0) { width = bytes.length; break; }
      width += columns;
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
