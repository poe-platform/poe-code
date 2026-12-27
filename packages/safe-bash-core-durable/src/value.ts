/** Shell data in the same JSON-safe form used by saved AST frames. */
export type Value = string | number[];
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function valueBytes(value: Value): Uint8Array {
  return typeof value === 'string' ? encoder.encode(value) : Uint8Array.from(value);
}

export function valueFromBytes(bytes: Uint8Array): Value {
  try { return decoder.decode(bytes); } catch { return Array.from(Uint8Array.prototype.values.call(bytes)); }
}

/** Only syntax and APIs that require Unicode text use this conversion. */
export function valueString(value: Value): string {
  return typeof value === 'string' ? value : decoder.decode(Uint8Array.from(value));
}

export function joinValues(values: readonly Value[], separator: Value = ''): Value {
  if (typeof separator === 'string' && values.every(value => typeof value === 'string')) return values.join(separator);
  const parts: Uint8Array[] = [];
  let text = '';
  let size = 0;
  const append = (value: Value): void => {
    if (typeof value === 'string') { text += value; return; }
    if (text) { const bytes = encoder.encode(text); parts.push(bytes); size += bytes.length; text = ''; }
    const bytes = valueBytes(value); parts.push(bytes); size += bytes.length;
  };
  for (let index = 0; index < values.length; index++) {
    if (index) append(separator);
    append(values[index]!);
  }
  if (text) { const bytes = encoder.encode(text); parts.push(bytes); size += bytes.length; }
  const output = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { output.set(part, offset); offset += part.length; }
  return valueFromBytes(output);
}

/** Bash/libc UTF-8 width, including extended forms; 0 is invalid, -1 incomplete. */
export function characterLength(bytes: Uint8Array, offset: number): number {
  const first = bytes[offset]!;
  if (first < 128) return 1;
  const width = first < 194 ? 0 : first < 224 ? 2 : first < 240 ? 3 : first < 248 ? 4 : first < 252 ? 5 : first < 254 ? 6 : 0;
  if (!width) return 0;
  for (let index = 1; index < width; index++) {
    if (offset + index === bytes.length) return -1;
    const byte = bytes[offset + index]!;
    if (byte < 128 || byte >= 192) return 0;
    if (index === 1 && (first === 224 && byte < 160 || first === 237 && byte >= 160 || first === 240 && byte < 144 ||
      first === 248 && byte < 136 || first === 252 && byte < 132)) return 0;
  }
  return width;
}

export function validCharacters(value: Value): boolean {
  if (typeof value === 'string') return true;
  const bytes = valueBytes(value);
  for (let offset = 0; offset < bytes.length;) {
    const width = characterLength(bytes, offset);
    if (width <= 0) return false;
    offset += width;
  }
  return true;
}

/** Invalid bytes remain individual characters; C/POSIX counts every byte. */
export function valueCharacters(value: Value, unicode = true): Value[] {
  if (typeof value === 'string' && unicode) return [...value];
  const bytes = valueBytes(value), result: Value[] = [];
  for (let offset = 0; offset < bytes.length;) {
    const width = unicode ? Math.max(1, characterLength(bytes, offset)) : 1;
    result.push(valueFromBytes(bytes.subarray(offset, offset + width))); offset += width;
  }
  return result;
}

export function equalValues(left: Value, right: Value): boolean {
  if (typeof left === 'string' && typeof right === 'string') return left === right;
  const a = valueBytes(left), b = valueBytes(right);
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

export function compareValues(left: Value, right: Value): number {
  const a = valueBytes(left), b = valueBytes(right);
  for (let index = 0; index < Math.min(a.length, b.length); index++) if (a[index] !== b[index]) return a[index]! - b[index]!;
  return a.length - b.length;
}

export function sliceValue(value: Value, start: number, end?: number): Value {
  return typeof value === 'string' ? value.slice(start, end) : valueFromBytes(Uint8Array.from(value.slice(start, end)));
}

/** Quote literal shell data without interpreting its bytes or escape sequences. */
export function quoteLiteral(value: Value): Value {
  const parts: Value[] = ["'"];
  let start = 0;
  for (let index = 0; index < value.length; index++) {
    if ((typeof value === 'string' ? value.charCodeAt(index) : value[index]) !== 39) continue;
    parts.push(sliceValue(value, start, index), "'\\''"); start = index + 1;
  }
  parts.push(sliceValue(value, start), "'");
  return joinValues(parts);
}

export function indexValue(value: Value, search: Value, from = 0): number {
  // Canonical byte-array values contain invalid UTF-8 and cannot occur in text.
  if (typeof value === 'string') return typeof search === 'string' ? value.indexOf(search, from) : -1;
  const bytes = valueBytes(search);
  for (let index = from; index <= value.length - bytes.length; index++) if (bytes.every((byte, part) => value[index + part] === byte)) return index;
  return -1;
}
