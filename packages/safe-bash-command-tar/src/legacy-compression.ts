import type { ByteSource } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { CodecReader } from "safe-bash-compression-engine/codec";
import { boundedCodec } from "safe-bash-compression-engine/bounded-codec";
import { gunzipMembers } from "safe-bash-compression-engine/gunzip";
import { crc32 } from "safe-bash-checksum-engine/crc32";
import { fail } from "safe-bash-io-engine/commands/archive/internal";

async function exact(input: InstanceType<typeof CodecReader>, size: number): Promise<Uint8Array> {
  const result = new Uint8Array(size);
  for (let offset = 0; offset < size;) {
    const chunk = await input.chunk();
    if (!chunk) fail("truncated compressed archive");
    const count = Math.min(chunk.length, size - offset);
    result.set(chunk.subarray(0, count), offset);
    offset += count;
    input.restore(chunk.subarray(count));
  }
  return result;
}

async function* chunks(input: InstanceType<typeof CodecReader>): ByteSource {
  for (;;) {
    const bytes = await input.chunk();
    if (!bytes) return;
    yield bytes;
  }
}

export async function* unixCompress(input: InstanceType<typeof CodecReader>, decode: boolean, signal: AbortSignal): ByteSource {
  if (decode) { yield* gunzipMembers(chunks(input), signal, false, () => {}); return; }
  yield Uint8Array.of(31, 157, 16); // Non-block LZW, at most 16 bits per code.
  const dictionary = new Map<number, number>();
  let next = 256, width = 9, word = -1, bit = 0;
  let group = new Uint8Array(width), output = new Uint8Array(64 * 1024), used = 0;
  for await (const bytes of chunks(input)) {
    for (const byte of bytes) {
      if (word < 0) { word = byte; continue; }
      const key = word * 256 + byte;
      const known = dictionary.get(key);
      if (known !== undefined) { word = known; continue; }
      const offset = bit >>> 3, shift = bit & 7;
      group[offset]! |= (word << shift) & 255;
      if (offset + 1 < group.length) group[offset + 1]! |= (word >>> (8 - shift)) & 255;
      if (offset + 2 < group.length) group[offset + 2]! |= word >>> (16 - shift);
      bit += width;
      if (bit === width * 8 || next === 1 << width && width < 16) {
        if (used + group.length > output.length) { yield output.subarray(0, used); output = new Uint8Array(64 * 1024); used = 0; }
        output.set(group, used); used += group.length;
        if (next === 1 << width && width < 16) width++;
        group = new Uint8Array(width); bit = 0;
      }
      if (next < 65536) dictionary.set(key, next++);
      word = byte;
    }
    await yieldTurn(signal);
  }
  if (word >= 0) {
    const offset = bit >>> 3, shift = bit & 7;
    group[offset]! |= (word << shift) & 255;
    if (offset + 1 < group.length) group[offset + 1]! |= (word >>> (8 - shift)) & 255;
    if (offset + 2 < group.length) group[offset + 2]! |= word >>> (16 - shift);
    bit += width;
  }
  if (used) yield output.subarray(0, used);
  if (bit) yield group.subarray(0, Math.ceil(bit / 8));
}

export async function* lzip(input: InstanceType<typeof CodecReader>, decode: boolean, signal: AbortSignal, level = 1): ByteSource {
  if (decode) {
    // liblzma's auto decoder validates lzip CRC, sizes and concatenated members.
    yield* boundedCodec(input, { format: "xz", decompress: true, level: 1 }, signal);
    return;
  }
  yield Uint8Array.of(76, 90, 73, 80, 1, 20); // Version 1, 1 MiB dictionary.
  let crc = 0, size = 0, memberSize = 26;
  const counted = new CodecReader((async function* () {
    for await (const bytes of chunks(input)) {
      crc = crc32(bytes, crc); size += bytes.length;
      yield bytes;
    }
  })(), signal);
  try {
    for await (const bytes of boundedCodec(counted, {
      format: "xz", decompress: false, level,
      lzma: { dictionary: 1 << 20, properties: 93, eos: true, size: 0 },
    }, signal)) { memberSize += bytes.length; yield bytes; }
  } finally { await counted.close(); }
  const trailer = new Uint8Array(20), view = new DataView(trailer.buffer);
  view.setUint32(0, crc, true);
  view.setBigUint64(4, BigInt(size), true);
  view.setBigUint64(12, BigInt(memberSize), true);
  yield trailer;
}

function adler32(bytes: Uint8Array): number {
  let a = 1, b = 0;
  for (const byte of bytes) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  return (b * 65536 + a) >>> 0;
}

/** LZO1X block decoding, with every literal and match bounded by the declared size. */
function unlzo(bytes: Uint8Array, size: number): Uint8Array {
  const output = new Uint8Array(size);
  let ip = 0, op = 0, state = 0;
  const byte = () => { if (ip >= bytes.length) fail("truncated LZO block"); return bytes[ip++]!; };
  const literals = (length: number) => {
    if (length > bytes.length - ip || length > size - op) fail("invalid LZO literal length");
    output.set(bytes.subarray(ip, ip + length), op); ip += length; op += length;
  };
  const length = (base: number) => {
    let result = base, value = byte();
    while (value === 0) { result += 255; value = byte(); }
    return result + value;
  };
  let token = byte();
  if (token > 17) { state = token - 17; literals(state); token = byte(); }
  for (;;) {
    let count: number, distance: number, trailing: number;
    if (token < 16) {
      if (state === 0) {
        count = token ? token + 3 : length(18);
        literals(count); state = count; token = byte(); continue;
      }
      const offset = byte();
      distance = 1 + (token >>> 2) + (offset << 2) + (state >= 4 ? 2048 : 0);
      count = state >= 4 ? 3 : 2; trailing = token & 3;
    } else if (token >= 64) {
      distance = 1 + ((token >>> 2) & 7) + (byte() << 3);
      count = (token >>> 5) + 1; trailing = token & 3;
    } else {
      count = token >= 32 ? token & 31 : token & 7;
      if (!count) count = length(token >= 32 ? 31 : 7);
      count += 2;
      const low = byte(), high = byte(); trailing = low & 3;
      distance = (low >>> 2) + (high << 6);
      if (token < 32) {
        distance += (token & 8) << 11;
        if (distance === 0) {
          if (count !== 3 || op !== size || ip !== bytes.length) fail("invalid LZO end marker");
          return output;
        }
        distance += 16384;
      } else distance++;
    }
    if (distance > op || count > size - op) fail("invalid LZO match");
    for (let index = 0; index < count; index++) { output[op] = output[op - distance]!; op++; }
    literals(trailing); state = trailing; token = byte();
  }
}

/** Greedy LZO1X matches; incompressible blocks are stored by the container. */
function lzo(bytes: Uint8Array): Uint8Array {
  const output: number[] = [], positions = new Int32Array(16384).fill(-1);
  let position = 0, literal = 0, trailing = -1;
  const extended = (value: number) => {
    while (value > 255) { output.push(0); value -= 255; }
    output.push(value);
  };
  const literals = (end: number) => {
    const size = end - literal;
    if (!size) return;
    if (!output.length && size <= 238) output.push(17 + size);
    else if (size <= 3 && trailing >= 0) output[trailing]! |= size;
    else if (size <= 18) output.push(size - 3);
    else { output.push(0); extended(size - 18); }
    for (let index = literal; index < end; index++) output.push(bytes[index]!);
  };
  while (position + 3 < bytes.length) {
    const hash = ((bytes[position]! * 251 + bytes[position + 1]!) * 251 + bytes[position + 2]!) & 16383;
    const previous = positions[hash]!; positions[hash] = position;
    let count = 0;
    if (previous >= 0 && position - previous <= 16384 && position > 0) {
      while (position + count < bytes.length && bytes[previous + count] === bytes[position + count]) count++;
    }
    if (count < 4) { position++; continue; }
    literals(position);
    if (count <= 33) output.push(32 | (count - 2));
    else { output.push(32); extended(count - 33); }
    const distance = position - previous - 1;
    trailing = output.length;
    output.push((distance & 63) << 2, distance >>> 6);
    position += count; literal = position;
  }
  literals(bytes.length); output.push(17, 0, 0);
  return Uint8Array.from(output);
}

const lzopMagic = [137, 76, 90, 79, 0, 13, 10, 26, 10];

export async function* lzop(input: InstanceType<typeof CodecReader>, decode: boolean, signal: AbortSignal): ByteSource {
  const word = async () => { const bytes = await exact(input, 4); return new DataView(bytes.buffer).getUint32(0); };
  if (!decode) {
    const header = new Uint8Array(25), view = new DataView(header.buffer);
    view.setUint16(0, 0x1030); view.setUint16(2, 0x20a0); view.setUint16(4, 0x0940);
    header[6] = 1; header[7] = 3; view.setUint32(8, 1); // LZO1X, Adler32 data checksum.
    const start = new Uint8Array(38); start.set(lzopMagic); start.set(header, 9);
    new DataView(start.buffer).setUint32(34, adler32(header)); yield start;
    for await (const chunk of chunks(input)) {
      for (let offset = 0; offset < chunk.length; offset += 64 * 1024) {
        const bytes = chunk.subarray(offset, offset + 64 * 1024);
        const block = new Uint8Array(12), view = new DataView(block.buffer);
        const compressed = lzo(bytes);
        const payload = compressed.length < bytes.length ? compressed : bytes;
        view.setUint32(0, bytes.length); view.setUint32(4, payload.length); view.setUint32(8, adler32(bytes));
        yield block; yield payload; await yieldTurn(signal);
      }
    }
    yield new Uint8Array(4); return;
  }
  for (;;) {
    const magic = await exact(input, 9);
    if (!lzopMagic.every((byte, index) => magic[index] === byte)) fail("invalid lzop header");
    const first = await exact(input, 7), version = new DataView(first.buffer).getUint16(0);
    if (version < 0x0940 || new DataView(first.buffer).getUint16(4) > 0x1040 || first[6]! < 1 || first[6]! > 3) fail("unsupported lzop version or method");
    const rest = await exact(input, version >= 0x0940 ? 18 : 13);
    const flags = new DataView(rest.buffer).getUint32(1);
    if (flags & ~0xff00330f) fail("unsupported lzop flags");
    const name = await exact(input, rest[rest.length - 1]!);
    const header = new Uint8Array(first.length + rest.length + name.length);
    header.set(first); header.set(rest, first.length); header.set(name, first.length + rest.length);
    if (await word() !== (flags & 0x1000 ? crc32(header) : adler32(header))) fail("invalid lzop header checksum");
    for (;;) {
      const size = await word();
      if (!size) break;
      if (size > 256 * 1024) fail("lzop block byte limit exceeded");
      const packed = await word();
      if (!packed || packed > size) fail("invalid lzop block size");
      const adler = flags & 1 ? await word() : undefined;
      const crc = flags & 0x100 ? await word() : undefined;
      const packedAdler = packed < size && flags & 2 ? await word() : undefined;
      const packedCrc = packed < size && flags & 0x200 ? await word() : undefined;
      const bytes = await exact(input, packed);
      if (packedAdler !== undefined && packedAdler !== adler32(bytes) || packedCrc !== undefined && packedCrc !== crc32(bytes)) fail("invalid lzop compressed checksum");
      const output = packed < size ? unlzo(bytes, size) : bytes;
      if (adler !== undefined && adler !== adler32(output) || crc !== undefined && crc !== crc32(output)) fail("invalid lzop data checksum");
      yield output; await yieldTurn(signal);
    }
    const next = await input.chunk();
    if (!next) return;
    input.restore(next);
  }
}
