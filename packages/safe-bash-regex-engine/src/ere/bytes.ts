import { EreLedger } from './limits.js';
import { EreUnsupportedError } from './errors.js';

export interface EreByteText {
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly offsets: readonly number[];
  /** Extended libc characters occupy two internal UTF-16 positions. */
  readonly codes: ReadonlyMap<number, number>;
}

export async function decodeEreBytes(input: Uint8Array, unicode: boolean, resource: 'patternBytes' | 'subjectBytes', ledger: EreLedger, signal?: AbortSignal): Promise<EreByteText> {
  ledger.check(signal);
  if (!(input instanceof Uint8Array)) throw new TypeError('Expected ERE bytes');
  ledger.admitInput(resource, input.length, signal);
  ledger.charge('allocationUnits', input.length * 6 + 4, signal);
  ledger.charge('work', input.length, signal);
  const bytes = new Uint8Array(input), offsets: number[] = [], codes = new Map<number, number>();
  const pending: string[] = [];
  let text = '', position = 0;
  for (let offset = 0; offset < bytes.length;) {
    const first = bytes[offset]!;
    if (first === 0) throw new EreUnsupportedError('NUL byte', offset);
    let width = !unicode || first < 128 ? 1 : first < 194 ? 0 : first < 224 ? 2 : first < 240 ? 3 : first < 248 ? 4 : first < 252 ? 5 : first < 254 ? 6 : 0;
    if (offset + width > bytes.length) width = 0;
    for (let part = 1; part < width; part++) {
      const byte = bytes[offset + part]!;
      if (byte < 128 || byte >= 192 || part === 1 && (first === 224 && byte < 160 || first === 237 && byte >= 160 || first === 240 && byte < 144 || first === 248 && byte < 136 || first === 252 && byte < 132)) { width = 0; break; }
    }
    let code = width === 0 ? 0xdc00 + first : width === 1 ? first : first & (0x7f >> width);
    for (let part = 1; part < width; part++) code = code * 64 + (bytes[offset + part]! & 63);
    offsets[position] = offset;
    if (code > 0x10ffff) codes.set(position, code);
    const character = String.fromCodePoint(code > 0x10ffff ? 0x10000 : code);
    if (character.length === 2) offsets[position + 1] = offset;
    pending.push(character); position += character.length; offset += width || 1;
    if (pending.length === 1024) { text += pending.join(''); pending.length = 0; }
    ledger.charge('work', 1, signal);
    const checkpoint = ledger.checkpoint(signal); if (checkpoint) await checkpoint;
  }
  offsets[position] = bytes.length;
  text += pending.join('');
  return { bytes, text, offsets, codes };
}
