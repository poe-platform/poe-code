import { colorSequence, parseColors, type ColorUnit } from './color.js';
import { formatFloat } from './float.js';
import { LITTLE_ENDIAN } from './format.js';
import { ASCII_CHAR } from './locale.js';
import { Budget, HexdumpError, raw } from './internal.js';

interface Conversion { prefix: string; color?: string; colors?: ColorUnit[]; code: string; flags: string; width: number; precision?: number; bytes: number }
type Part = string | Conversion;
interface Unit { repeat: number; bytes: number; explicitRepeat: boolean; parts: Part[] }
export interface CustomFormat { units: Unit[]; size: number; finalUnit?: Unit }

/** Parse the hexdump format grammar without evaluating format text as code. */
export function parseCustom(text: string, budget: Budget): CustomFormat {
  budget.charge(text.length);
  budget.retain(text.length * 2);
  let retained = text.length * 2;
  try {
    let at = 0;
    const fail = (): never => { throw new HexdumpError(`bad format: ${text}`); };
    const space = (): void => { while (at < text.length && ' \t\n\r'.includes(text[at]!)) at++; };
    const integer = (): number | undefined => {
      const start = at;
      while (at < text.length && '0123456789'.includes(text[at]!)) at++;
      if (start === at) return undefined;
      const value = Number(text.slice(start, at));
      if (!Number.isSafeInteger(value)) fail();
      return value;
    };
    const units: Unit[] = [];
    while (at < text.length) {
      space(); if (at === text.length) break;
      // Own the unit and its parts array before constructing either.
      budget.retain(64);
      retained += 64;
      const repeat = integer(); space();
      let size: number | undefined;
      if (text[at] === '/') { at++; space(); size = integer() || undefined; space(); }
      if (text[at++] !== '"') fail();
      const parts: Part[] = [];
      let conversions = 0, convertedBytes = 0;
      let literal = '';
      while (at < text.length && text[at] !== '"') {
        let ch = text[at++]!;
        if (ch === '\\') {
          ch = text[at++] ?? fail();
          literal += ({ a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' } as Record<string, string>)[ch] ?? ch;
        } else if (ch !== '%') literal += ch;
        else if (text[at] === '%') { at++; literal += '%'; }
        else {
          // Conversion fields and the containing array slot; strings are covered
          // by the text reservation above.
          budget.retain(96);
          retained += 96;
          let flags = '';
          while (at < text.length && '#0- +'.includes(text[at]!)) flags += text[at++]!;
          const width = integer() ?? 0;
          let precision: number | undefined;
          if (text[at] === '.') { at++; precision = integer() ?? 0; }
          let code = text[at++] ?? fail();
          if (code === '_') { code += text[at++] ?? fail(); if (code === '_a' || code === '_A') code += text[at++] ?? fail(); }
          if (!['d', 'i', 'o', 'u', 'x', 'X', 'c', 's', 'e', 'E', 'f', 'g', 'G', '_c', '_p', '_u', '_ad', '_ao', '_ax', '_Ad', '_Ao', '_Ax'].includes(code)) fail();
          const bytes = code.startsWith('_a') || code.startsWith('_A') ? 0 : size ?? (code === 's' ? precision ?? fail() : ['c', '_c', '_p', '_u'].includes(code) ? 1 : ['e', 'E', 'f', 'g', 'G'].includes(code) ? 8 : 4);
          if (bytes < 0 || (code !== 's' && ![0, 1, 2, 4, 8].includes(bytes))) fail();
          if (['c', '_c', '_p', '_u'].includes(code) && bytes !== 1) fail();
          if (['e', 'E', 'f', 'g', 'G'].includes(code) && bytes !== 4 && bytes !== 8) fail();
          budget.check(width, budget.limits.maxBufferedBytes, 'format width');
          budget.check(precision ?? 0, budget.limits.maxBufferedBytes, 'format precision');
          let color: string | undefined;
          if (text.startsWith('_L', at)) {
            at += 2;
            if (text[at++] !== '[') fail();
            const start = at;
            while (at < text.length && text[at] !== ']' && text[at] !== '"') at++;
            if (text[at] !== ']') fail();
            color = text.slice(start, at++);
          }
          parts.push({ prefix: literal, code, flags, width, ...(precision === undefined ? {} : { precision }), bytes, ...(color === undefined ? {} : { color }) });
          if (bytes > 0) { conversions++; convertedBytes += bytes; }
          literal = '';
        }
      }
      if (text[at++] !== '"') fail();
      if (literal) {
        budget.retain(8);
        retained += 8;
        parts.push(literal);
      }
      if (size !== undefined && conversions > 1) fail();
      const bytes = size ?? convertedBytes;
      budget.check(bytes * (repeat ?? 1), budget.limits.maxBufferedBytes, 'format block');
      units.push({ repeat: repeat ?? 1, explicitRepeat: repeat !== undefined, bytes, parts });
    }
    const size = units.reduce((total, unit) => total + unit.bytes * unit.repeat, 0);
    budget.check(size, budget.limits.maxBufferedBytes, 'format block');
    const finalUnit = units.findLast(unit => unit.parts.some(part => typeof part !== 'string' && part.code.startsWith('_A')));
    return { units, size, ...(finalUnit ? { finalUnit } : {}) };
  } catch (error) {
    budget.retain(-retained);
    throw error;
  }
}

export function enableColors(format: CustomFormat, budget: Budget): void {
  for (const unit of format.units) for (const part of unit.parts) {
    if (typeof part !== 'string' && part.color !== undefined) part.colors = parseColors(part.color, part.bytes, budget);
  }
}

/** The single-byte, zero-padded hex form needs neither BigInt nor padding. */
export function byteHexDigits(format: CustomFormat): string | undefined {
  if (format.units.length !== 1) return;
  const unit = format.units[0]!;
  if (unit.repeat !== 1 || unit.bytes !== 1 || unit.parts.length !== 1) return;
  const part = unit.parts[0]!;
  if (typeof part === 'string' || part.bytes !== 1 || part.prefix || part.colors?.length
    || part.flags !== '0' || part.width !== 2 || part.precision !== undefined) return;
  if (part.code === 'x') return '0123456789abcdef';
  if (part.code === 'X') return '0123456789ABCDEF';
}

const controls = ['nul', 'soh', 'stx', 'etx', 'eot', 'enq', 'ack', 'bel', 'bs', 'ht', 'lf', 'vt', 'ff', 'cr', 'so', 'si', 'dle', 'dc1', 'dc2', 'dc3', 'dc4', 'nak', 'syn', 'etb', 'can', 'em', 'sub', 'esc', 'fs', 'gs', 'rs', 'us'];
function converted(part: Conversion, block: Uint8Array, offset: number, used: number, address: number, budget: Budget, characters: readonly string[], decimalPoint: string, pending: number): string {
  const { flags, width, precision, bytes } = part;
  let { code } = part;
  const capacity = (length: number): void => {
    const total = pending + Math.max(width, length);
    budget.buffered(total * 6);
    budget.outputCapacity(total);
  };
  capacity(0);
  budget.charge(width);
  if (bytes && offset >= used) return ' '.repeat(width);
  let value = 0n;
  for (let remaining = code === 's' || ['e', 'E', 'f', 'g', 'G'].includes(code) ? 0 : bytes; remaining > 0; remaining--) {
    const i = LITTLE_ENDIAN ? remaining - 1 : bytes - remaining;
    value = value * 256n + BigInt(offset + i < used ? block[offset + i]! : 0);
  }
  let label: string | undefined;
  if (code === '_c' || code === '_u') {
    const byte = Number(value);
    const character = characters[byte]!;
    const printable = character !== '.' || byte === 46;
    label = code === '_u' ? controls[byte] ?? (byte === 127 ? 'del' : undefined)
      : ({ 0: '\\0', 7: '\\a', 8: '\\b', 9: '\\t', 10: '\\n', 11: '\\v', 12: '\\f', 13: '\\r' } as Record<number, string>)[byte];
    if (code === '_c' && label === undefined && !printable) {
      capacity(Math.min(3, precision ?? 3));
      label = byte.toString(8).padStart(3, '0');
    }
    code = label !== undefined ? 's' : printable ? '_p' : 'x';
  }
  let text: string;
  if (label !== undefined) {
    const length = Math.min(label.length, precision ?? label.length);
    capacity(length);
    text = label.slice(0, length);
  } else if (code === 's') {
    let end = Math.min(used, offset + bytes, offset + (precision ?? bytes));
    for (let i = offset; i < end; i++) if (block[i] === 0) { end = i; break; }
    capacity(end - offset);
    text = raw(block.subarray(offset, end));
  } else if (code === 'c' || code === '_p') {
    capacity(1);
    const byte = Number(value);
    text = code === 'c' ? String.fromCharCode(byte) : characters[byte]!;
  } else if (['e', 'E', 'f', 'g', 'G'].includes(code)) {
    const copy = new Uint8Array(bytes); copy.set(block.subarray(offset, Math.min(used, offset + bytes)));
    const view = new DataView(copy.buffer), number = bytes === 4 ? view.getFloat32(0, LITTLE_ENDIAN) : view.getFloat64(0, LITTLE_ENDIAN);
    // Numeric comparisons cannot distinguish the encoded signs of NaNs.
    const negative = copy[LITTLE_ENDIAN ? bytes - 1 : 0]! >= 0x80;
    text = formatFloat(number, negative, code, flags, precision, budget, capacity).replace(".", decimalPoint);
    if (flags.includes('0') && !flags.includes('-') && Number.isFinite(number)) {
      const signed = text.startsWith('-') || text.startsWith('+') || text.startsWith(' ');
      capacity(text.length);
      text = signed ? text[0]! + text.slice(1).padStart(Math.max(0, width - 1), '0') : text.padStart(width, '0');
    }
  } else {
    const addressCode = code.startsWith('_');
    if (addressCode) value = BigInt(address + offset);
    else if ((code === 'd' || code === 'i') && value >= 1n << BigInt(bytes * 8 - 1)) value -= 1n << BigInt(bytes * 8);
    const kind = code.at(-1)!;
    const radix = kind === 'x' || kind === 'X' ? 16 : kind === 'o' ? 8 : 10;
    const sign = value < 0n ? '-' : (code === 'd' || code === 'i' || code.endsWith('d')) && flags.includes('+') ? '+' : (code === 'd' || code === 'i' || code.endsWith('d')) && flags.includes(' ') ? ' ' : '';
    const unpadded = value === 0n && precision === 0 ? '' : (value < 0n ? -value : value).toString(radix);
    const prefix = flags.includes('#') ? radix === 16 && value !== 0n ? '0x' : radix === 8 && !unpadded.startsWith('0') && (precision ?? 0) <= unpadded.length ? '0' : '' : '';
    const length = Math.max(width, sign.length + prefix.length + Math.max(unpadded.length, precision ?? 0));
    capacity(length);
    budget.charge(precision ?? 0);
    const digits = unpadded.padStart(precision ?? 0, '0');
    text = sign + prefix + digits;
    if (flags.includes('0') && !flags.includes('-') && precision === undefined) text = sign + prefix + digits.padStart(Math.max(0, width - sign.length - prefix.length), '0');
    if (kind === 'X') text = text.toUpperCase();
  }
  capacity(text.length);
  return flags.includes('-') ? text.padEnd(width, ' ') : text.padStart(width, ' ');
}

export async function formatCustom(format: CustomFormat, block: Uint8Array, used: number, address: number, final: boolean, budget: Budget, characters: readonly string[] = ASCII_CHAR, decimalPoint = "."): Promise<string> {
  let offset = 0, result = '';
  const append = (text: string): void => {
    budget.buffered((result.length + text.length) * 6);
    budget.outputCapacity(result.length + text.length);
    budget.retain(text.length * 2);
    result += text;
  };
  try {
  for (const [index, unit] of format.units.entries()) {
    if (final && unit !== format.finalUnit) continue;
    if (!final && unit.parts.some(part => typeof part !== 'string' && part.code.startsWith('_A'))) break;
    const repeat = !final && index === format.units.length - 1 && !unit.explicitRepeat && unit.bytes && format.size < block.length ? unit.repeat + Math.floor((block.length - format.size) / unit.bytes) : unit.repeat;
    for (let count = 0; count < repeat; count++) {
      budget.charge(unit.bytes + 1);
      const cp = budget.checkpointWork(); if (cp) await cp;
      let position = offset;
      for (let i = 0; i < unit.parts.length; i++) {
        const part = unit.parts[i]!;
        if (typeof part === 'string') {
          let end = part.length;
          if (count === repeat - 1 && repeat > 1 && i === unit.parts.length - 1 && end && ' \t\n\r\f\v'.includes(part[end - 1]!)) end--;
          append(part.slice(0, end));
        } else {
          if ((part.code.startsWith('_a') || part.code.startsWith('_A') || part.colors?.length) && position > Number.MAX_SAFE_INTEGER - address) {
            throw new HexdumpError('offset exceeds safe integer range');
          }
          const sequence = part.colors ? colorSequence(part.colors, block, position, used, address, part.bytes, budget) : '';
          const pending = result.length + part.prefix.length + (sequence ? sequence.length + 4 : 0);
          const text = part.prefix + converted(part, block, position, used, address, budget, characters, decimalPoint, pending);
          append(sequence ? sequence + text + '\x1b[0m' : text);
          position += part.bytes;
        }
      }
      offset += unit.bytes;
    }
  }
  return result;
  } finally { budget.retain(-result.length * 2); }
}
