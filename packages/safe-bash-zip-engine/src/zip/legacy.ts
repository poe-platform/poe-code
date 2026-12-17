import type { CodecInput } from "safe-bash-compression-engine/codec";
import type { ByteSource } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { fail, type ArchiveLimits } from "safe-bash-io-engine/commands/archive/internal";

class Bits {
  private chunk: Uint8Array = new Uint8Array();
  private offset = 0;
  private value = 0;
  private available = 0;
  private work = 0;
  constructor(private readonly input: CodecInput, private readonly limits: ArchiveLimits, private readonly signal: AbortSignal) {}
  async read(width: number): Promise<number> {
    if (++this.work > this.limits.maxPatternSteps) fail("ZIP codec work limit exceeded");
    if ((this.work & 4095) === 0) await yieldTurn(this.signal);
    this.signal.throwIfAborted();
    while (this.available < width) {
      if (this.offset === this.chunk.length) {
        const chunk = await this.input.chunk();
        if (!chunk) fail("ZIP truncated legacy compressed data");
        this.chunk = chunk;
        this.offset = 0;
        if (!chunk.length) continue;
      }
      this.value |= this.chunk[this.offset++]! << this.available;
      this.available += 8;
    }
    const value = this.value & ((1 << width) - 1);
    this.value >>>= width;
    this.available -= width;
    return value;
  }
  align(): void { this.value = 0; this.available = 0; }
  finish(): void {
    if (this.offset < this.chunk.length) this.input.restore(this.chunk.subarray(this.offset));
  }
}

class Huffman {
  private readonly counts = new Uint16Array(17);
  private readonly first = new Uint32Array(17);
  private readonly offsets = new Uint16Array(17);
  private readonly symbols: Uint16Array;
  constructor(lengths: Uint8Array, complete = false) {
    this.symbols = new Uint16Array(lengths.length);
    for (const length of lengths) {
      if (length > 16) fail("ZIP invalid Huffman length");
      if (length) this.counts[length] = this.counts[length]! + 1;
    }
    let code = 0, offset = 0;
    for (let length = 1; length <= 16; length++) {
      this.first[length] = code;
      this.offsets[length] = offset;
      offset += this.counts[length]!;
      code += this.counts[length]!;
      if (code > 2 ** length) fail("ZIP oversubscribed Huffman tree");
      code *= 2;
    }
    if (code !== 131072 && (complete || offset !== 1 || this.counts[1] !== 1) && offset !== 0) fail("ZIP incomplete Huffman tree");
    if (complete && !offset) fail("ZIP empty Huffman tree");
    const next = this.offsets.slice();
    for (let symbol = 0; symbol < lengths.length; symbol++) {
      const length = lengths[symbol]!;
      if (length) {
        this.symbols[next[length]!] = symbol;
        next[length] = next[length]! + 1;
      }
    }
  }
  async read(bits: Bits, inverted = false): Promise<number> {
    let code = 0;
    for (let length = 1; length <= 16; length++) {
      code = code * 2 + ((await bits.read(1)) ^ Number(inverted));
      const index = code - this.first[length]!;
      if (index >= 0 && index < this.counts[length]!) return this.symbols[this.offsets[length]! + index]!;
    }
    fail("ZIP invalid Huffman code");
  }
}

class Output {
  readonly window: Uint8Array;
  size = 0;
  private used = 0;
  private bytes: Uint8Array;
  constructor(private readonly expected: number, private readonly chunkSize: number, windowSize: number) {
    this.window = new Uint8Array(windowSize);
    this.bytes = new Uint8Array(chunkSize);
  }
  put(value: number): Uint8Array | undefined {
    if (this.size >= this.expected) fail("ZIP uncompressed size mismatch");
    this.window[this.size++ % this.window.length] = value;
    this.bytes[this.used++] = value;
    if (this.used === this.bytes.length) {
      const bytes = this.bytes;
      this.bytes = new Uint8Array(this.chunkSize);
      this.used = 0;
      return bytes;
    }
  }
  tail(): Uint8Array { return this.bytes.subarray(0, this.used); }
}

async function* unshrink(bits: Bits, output: Output, expected: number): ByteSource {
  const prefixes = new Int16Array(8192).fill(-1);
  const suffixes = new Uint8Array(8192);
  const parents = new Uint8Array(8192);
  const stack = new Uint8Array(8192);
  let width = 9, next = 257, previous = -1, first = 0;
  while (output.size < expected) {
    const code = await bits.read(width);
    if (code === 256) {
      const control = await bits.read(width);
      if (control === 1) {
        if (++width > 13) fail("ZIP invalid shrink code width");
      } else if (control === 2) {
        parents.fill(0);
        for (let i = 257; i < 8192; i++) if (prefixes[i]! >= 0) parents[prefixes[i]!] = 1;
        for (let i = 257; i < 8192; i++) if (!parents[i]) prefixes[i] = -1;
        next = 257;
      } else fail("ZIP invalid shrink control code");
      continue;
    }
    let current = code, used = 0;
    while (next < 8192 && prefixes[next]! >= 0) next++;
    if (current >= 257 && prefixes[current] === -1) {
      if (previous < 0 || current !== next) fail("ZIP invalid shrink dictionary code");
      stack[used++] = first;
      current = previous;
    }
    while (current >= 257) {
      if (used >= stack.length || prefixes[current]! < 0) fail("ZIP invalid shrink dictionary chain");
      stack[used++] = suffixes[current]!;
      current = prefixes[current]!;
    }
    if (current < 0 || current === 256) fail("ZIP invalid shrink literal");
    first = current;
    stack[used++] = first;
    if (previous >= 0 && next < 8192) {
      prefixes[next] = previous;
      suffixes[next++] = first;
    }
    previous = code;
    while (used) {
      const chunk = output.put(stack[--used]!);
      if (chunk) yield chunk;
    }
  }
}

async function implodeTree(bits: Bits, size: number): Promise<Huffman> {
  const runs = (await bits.read(8)) + 1, lengths = new Uint8Array(size);
  let offset = 0;
  for (let i = 0; i < runs; i++) {
    const run = await bits.read(8), count = (run >>> 4) + 1;
    if (offset + count > size) fail("ZIP invalid implode tree run");
    lengths.fill((run & 15) + 1, offset, offset + count);
    offset += count;
  }
  if (offset !== size) fail("ZIP incomplete implode tree");
  return new Huffman(lengths, true);
}

async function* explode(bits: Bits, output: Output, expected: number, flags: number): ByteSource {
  const literals = flags & 4 ? await implodeTree(bits, 256) : undefined;
  const lengths = await implodeTree(bits, 64), distances = await implodeTree(bits, 64);
  const lowWidth = flags & 2 ? 7 : 6;
  while (output.size < expected) {
    let count = 1, distance = 0, literal = 0;
    if (await bits.read(1)) literal = literals ? await literals.read(bits, true) : await bits.read(8);
    else {
      const low = await bits.read(lowWidth);
      distance = ((await distances.read(bits, true)) << lowWidth) + low + 1;
      const length = await lengths.read(bits, true);
      count = length + (literals ? 3 : 2) + (length === 63 ? await bits.read(8) : 0);
    }
    while (count--) {
      // PKZIP's implode dictionary is initialized to zero, including references
      // before the first output byte (unlike DEFLATE's distance validation).
      const value = distance ? output.window[(output.size - distance) & 8191]! : literal;
      const chunk = output.put(value);
      if (chunk) yield chunk;
    }
  }
}

const lengthBases = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 3];
const lengthExtra = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 16];
const codeOrder = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

async function* inflate64(bits: Bits, output: Output): ByteSource {
  let final = 0;
  do {
    final = await bits.read(1);
    const kind = await bits.read(2);
    if (kind === 0) {
      bits.align();
      const size = await bits.read(16), inverse = await bits.read(16);
      if ((size ^ inverse) !== 65535) fail("ZIP invalid Deflate64 stored length");
      for (let i = 0; i < size; i++) {
        const chunk = output.put(await bits.read(8));
        if (chunk) yield chunk;
      }
      continue;
    }
    if (kind === 3) fail("ZIP invalid Deflate64 block");
    let literalLengths: Uint8Array, distanceLengths: Uint8Array;
    if (kind === 1) {
      literalLengths = new Uint8Array(288);
      literalLengths.fill(8, 0, 144); literalLengths.fill(9, 144, 256);
      literalLengths.fill(7, 256, 280); literalLengths.fill(8, 280);
      distanceLengths = new Uint8Array(32).fill(5);
    } else {
      const literalCount = (await bits.read(5)) + 257, distanceCount = (await bits.read(5)) + 1;
      const codeCount = (await bits.read(4)) + 4;
      if (literalCount > 286) fail("ZIP invalid Deflate64 literal count");
      const codeLengths = new Uint8Array(19);
      for (let i = 0; i < codeCount; i++) codeLengths[codeOrder[i]!] = await bits.read(3);
      const codes = new Huffman(codeLengths, true), lengths = new Uint8Array(literalCount + distanceCount);
      for (let offset = 0; offset < lengths.length;) {
        const code = await codes.read(bits);
        if (code < 16) lengths[offset++] = code;
        else {
          if (code === 16 && !offset) fail("ZIP invalid Deflate64 repeat");
          const count = code === 16 ? (await bits.read(2)) + 3 : code === 17 ? (await bits.read(3)) + 3 : (await bits.read(7)) + 11;
          if (offset + count > lengths.length) fail("ZIP invalid Deflate64 tree run");
          lengths.fill(code === 16 ? lengths[offset - 1]! : 0, offset, offset + count);
          offset += count;
        }
      }
      literalLengths = lengths.subarray(0, literalCount);
      distanceLengths = lengths.subarray(literalCount);
      if (!literalLengths[256]) fail("ZIP missing Deflate64 end code");
    }
    const literals = new Huffman(literalLengths), distances = new Huffman(distanceLengths);
    for (;;) {
      const symbol = await literals.read(bits);
      if (symbol === 256) break;
      let count = 1, distance = 0;
      if (symbol > 256) {
        if (symbol > 285) fail("ZIP invalid Deflate64 length code");
        count = lengthBases[symbol - 257]! + await bits.read(lengthExtra[symbol - 257]!);
        const code = await distances.read(bits), extra = code < 4 ? 0 : (code >>> 1) - 1;
        distance = code < 4 ? code + 1 : ((2 + (code & 1)) << extra) + 1 + await bits.read(extra);
        if (distance > output.size) fail("ZIP invalid Deflate64 distance");
      }
      while (count--) {
        const chunk = output.put(distance ? output.window[(output.size - distance) & 65535]! : symbol);
        if (chunk) yield chunk;
      }
    }
  } while (!final);
}

/** ZIP APPNOTE methods 1, 6 and 9; dictionaries never grow with member size. */
export async function* zipLegacy(input: CodecInput, method: number, flags: number, size: number, limits: ArchiveLimits, signal: AbortSignal): ByteSource {
  const bits = new Bits(input, limits, signal);
  const output = new Output(size, Math.min(limits.chunkSize, 65536), method === 9 ? 65536 : 8192);
  try {
    const decoded = method === 1 ? unshrink(bits, output, size) : method === 6 ? explode(bits, output, size, flags) : inflate64(bits, output);
    for await (const chunk of decoded) {
      yield chunk;
      await yieldTurn(signal);
    }
    const tail = output.tail();
    if (tail.length) yield tail;
  } finally { bits.finish(); }
}
