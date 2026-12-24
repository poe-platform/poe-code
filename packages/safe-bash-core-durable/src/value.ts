/** Shell data in the same JSON-safe form used by saved AST frames. */
export type Value = string | number[];
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function valueBytes(value: Value): Uint8Array {
  return typeof value === 'string' ? encoder.encode(value) : Uint8Array.from(value);
}

export function valueFromBytes(bytes: Uint8Array): Value {
  try { return decoder.decode(bytes); } catch { return Array.from(bytes); }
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

/** Invalid UTF-8 bytes remain individual characters; C/POSIX counts every byte. */
export function valueCharacters(value: Value, unicode = true): Value[] {
  if (typeof value === 'string' && unicode) return [...value];
  const bytes = valueBytes(value), result: Value[] = [];
  for (let offset = 0; offset < bytes.length;) {
    const first = bytes[offset]!;
    const width = !unicode || first < 194 ? 1 : first < 224 ? 2 : first < 240 ? 3 : first < 245 ? 4 : 1;
    const character = valueFromBytes(bytes.subarray(offset, offset + width));
    if (typeof character === 'string' && [...character].length === 1) { result.push(character); offset += width; }
    else { result.push([first]); offset++; }
  }
  return result;
}

export function equalValues(left: Value, right: Value): boolean {
  if (typeof left === 'string' && typeof right === 'string') return left === right;
  const a = valueBytes(left), b = valueBytes(right);
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

export function sliceValue(value: Value, start: number, end?: number): Value {
  return typeof value === 'string' ? value.slice(start, end) : valueFromBytes(Uint8Array.from(value.slice(start, end)));
}

export function indexValue(value: Value, search: string, from = 0): number {
  if (typeof value === 'string') return value.indexOf(search, from);
  const bytes = encoder.encode(search);
  for (let index = from; index <= value.length - bytes.length; index++) if (bytes.every((byte, part) => value[index + part] === byte)) return index;
  return -1;
}
