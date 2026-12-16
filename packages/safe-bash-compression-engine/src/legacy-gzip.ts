import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { ByteSource } from "safe-bash-contracts";

class Bits {
  private value = 0;
  private available = 0;
  constructor(private readonly input: { byte(): Promise<number | undefined> }, private readonly padEnd = false) {}
  async read(width: number): Promise<number> {
    while (this.available < width) {
      const byte = await this.input.byte();
      if (byte === undefined && !this.padEnd) throw new PublicDiagnostic("unexpected end of file");
      this.value = (this.value << 8) | (byte ?? 0);
      this.available += 8;
    }
    this.available -= width;
    return (this.value >>> this.available) & ((1 << width) - 1);
  }
}

// pack uses reversed canonical codes: the shortest leaves have the highest codes.
export async function* unpack(input: { required(): Promise<number>; byte(): Promise<number | undefined> }, signal: AbortSignal): ByteSource {
  let expected = 0;
  for (let i = 0; i < 4; i++) expected = expected * 256 + await input.required();
  const depth = await input.required();
  if (!depth || depth > 25) throw new PublicDiagnostic("invalid pack Huffman code length");
  const counts = new Uint16Array(depth + 1);
  const first = new Uint32Array(depth + 1);
  const offsets = new Uint16Array(depth + 1);
  let total = 0;
  for (let length = 1; length <= depth; length++) {
    offsets[length] = total;
    counts[length] = await input.required();
    total += counts[length]!;
  }
  if (total >= 256) throw new PublicDiagnostic("invalid pack Huffman tree");
  counts[depth] = counts[depth]! + 2; // The final literal and EOF are omitted from the stored count.
  const literals = new Uint8Array(total + 1);
  for (let i = 0; i < literals.length; i++) literals[i] = await input.required();
  let nodes = 0;
  for (let length = depth; length > 0; length--) {
    if (nodes % 2) throw new PublicDiagnostic("invalid pack Huffman tree");
    first[length] = nodes / 2;
    nodes = first[length]! + counts[length]!;
  }
  if (nodes !== 2) throw new PublicDiagnostic("invalid pack Huffman tree");
  const bits = new Bits(input);
  let output = new Uint8Array(8192), used = 0, size = 0;
  for (;;) {
    let code = 0, length = 0;
    do { code = code * 2 + await bits.read(1); length++; }
    while (length < depth && code < first[length]!);
    const index = code - first[length]!;
    if (index < 0 || index >= counts[length]!) throw new PublicDiagnostic("invalid pack code");
    if (length === depth && index === counts[depth]! - 1) break;
    if (++size > expected) throw new PublicDiagnostic("invalid pack length");
    output[used++] = literals[offsets[length]! + index]!;
    if (used === output.length) {
      yield output;
      await yieldTurn(signal);
      output = new Uint8Array(8192); used = 0;
    }
  }
  if (size !== expected) throw new PublicDiagnostic("invalid pack length");
  if (used) yield output.subarray(0, used);
}

// LZH uses canonical Huffman tables for code lengths, literals/matches and distances.
class Huffman {
  private readonly counts = new Uint16Array(17);
  private readonly first = new Uint32Array(17);
  private readonly offsets = new Uint16Array(17);
  private readonly symbols: Uint16Array;
  constructor(lengths: Uint8Array, private readonly constant?: number) {
    this.symbols = new Uint16Array(lengths.length);
    if (constant !== undefined) {
      if (constant >= lengths.length) throw new PublicDiagnostic("invalid LZH symbol");
      return;
    }
    for (const length of lengths) {
      if (length > 16) throw new PublicDiagnostic("invalid LZH code length");
      if (length) this.counts[length] = this.counts[length]! + 1;
    }
    let code = 0, offset = 0;
    for (let length = 1; length <= 16; length++) {
      this.first[length] = code;
      this.offsets[length] = offset;
      offset += this.counts[length]!;
      code = (code + this.counts[length]!) * 2;
    }
    if (code !== 131072) throw new PublicDiagnostic("invalid LZH Huffman tree");
    const next = this.offsets.slice();
    for (let symbol = 0; symbol < lengths.length; symbol++) {
      const length = lengths[symbol]!;
      if (length) {
        this.symbols[next[length]!] = symbol;
        next[length] = next[length]! + 1;
      }
    }
  }
  async read(bits: Bits): Promise<number> {
    if (this.constant !== undefined) return this.constant;
    let code = 0;
    for (let length = 1; length <= 16; length++) {
      code = code * 2 + await bits.read(1);
      const index = code - this.first[length]!;
      if (index >= 0 && index < this.counts[length]!) return this.symbols[this.offsets[length]! + index]!;
    }
    throw new PublicDiagnostic("invalid LZH code");
  }
}

async function readLengths(bits: Bits, size: number, width: number, skip: number): Promise<Huffman> {
  const count = await bits.read(width), lengths = new Uint8Array(size);
  if (!count) return new Huffman(lengths, await bits.read(width));
  if (count > size) throw new PublicDiagnostic("invalid LZH table size");
  for (let i = 0; i < count;) {
    let length = await bits.read(3);
    if (length === 7) while (await bits.read(1)) {
      if (++length > 16) throw new PublicDiagnostic("invalid LZH code length");
    }
    lengths[i++] = length;
    if (i === skip) {
      i += await bits.read(2);
      if (i > count) throw new PublicDiagnostic("invalid LZH zero run");
    }
  }
  return new Huffman(lengths);
}

export async function* unlzh(input: { byte(): Promise<number | undefined> }, signal: AbortSignal): ByteSource {
  // SCO LZH pads EOF with zero bits, including its terminating zero-size block.
  const bits = new Bits(input, true), window = new Uint8Array(8192);
  let position = 0, used = 0, output = new Uint8Array(8192);
  for (;;) {
    signal.throwIfAborted();
    const count = await bits.read(16);
    if (!count) break;
    const codes = await readLengths(bits, 19, 5, 3);
    const lengths = new Uint8Array(510), lengthCount = await bits.read(9);
    let literals: Huffman;
    if (!lengthCount) literals = new Huffman(lengths, await bits.read(9));
    else {
      if (lengthCount > lengths.length) throw new PublicDiagnostic("invalid LZH table size");
      for (let i = 0; i < lengthCount;) {
        const code = await codes.read(bits);
        if (code > 2) lengths[i++] = code - 2;
        else {
          i += code === 0 ? 1 : code === 1 ? (await bits.read(4)) + 3 : (await bits.read(9)) + 20;
          if (i > lengthCount) throw new PublicDiagnostic("invalid LZH zero run");
        }
      }
      literals = new Huffman(lengths);
    }
    const distances = await readLengths(bits, 14, 4, -1);
    for (let i = 0; i < count; i++) {
      const symbol = await literals.read(bits);
      let length = 1, distance = 0;
      if (symbol >= 256) {
        length = symbol - 253;
        const code = await distances.read(bits);
        distance = 1 + (code ? (1 << (code - 1)) + await bits.read(code - 1) : 0);
      }
      for (let j = 0; j < length; j++) {
        const value = distance ? window[(position - distance) & 8191]! : symbol;
        window[position] = value;
        position = (position + 1) & 8191;
        output[used++] = value;
        if (used === output.length) {
          yield output;
          await yieldTurn(signal);
          output = new Uint8Array(8192); used = 0;
        }
      }
    }
    await yieldTurn(signal);
  }
  if (used) yield output.subarray(0, used);
}
