/** Cap the module's own linear memory; a worker heap limit does not bound WASM. */
export function limitRubyMemory(bytes: Uint8Array, maxBytes: number): Uint8Array<ArrayBuffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 65536 || maxBytes > 2 ** 32 || maxBytes % 65536) {
    throw new RangeError('Ruby memoryBytes must be a positive multiple of 65536, at most 4 GiB');
  }
  if (bytes.length < 8 || [0, 97, 115, 109, 1, 0, 0, 0].some((value, index) => bytes[index] !== value)) {
    throw new TypeError('Invalid Ruby WASM module');
  }
  let offset = 8;
  const read = (): number => {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const byte = bytes[offset++];
      if (byte === undefined || (shift === 28 && byte > 15)) throw new TypeError('Invalid WASM integer');
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new TypeError('Invalid WASM integer');
  };
  const encode = (value: number): number[] => {
    const encoded = [];
    do {
      const byte = value % 128;
      value = Math.floor(value / 128);
      encoded.push(byte + (value ? 128 : 0));
    } while (value);
    return encoded;
  };
  while (offset < bytes.length) {
    const start = offset;
    const section = bytes[offset++];
    const size = read();
    const end = offset + size;
    if (end > bytes.length) throw new TypeError('Truncated WASM section');
    if (section === 5) {
      if (read() !== 1) throw new TypeError('Ruby requires exactly one WASM memory');
      const flags = read();
      if (flags !== 0 && flags !== 1) throw new TypeError('Unsupported Ruby WASM memory');
      const initial = read();
      const maximum = Math.min(maxBytes / 65536, flags === 1 ? read() : 65536);
      if (offset !== end || initial > maximum) throw new RangeError('Ruby memoryBytes is below the runtime minimum');
      const memory = [1, 1, ...encode(initial), ...encode(maximum)];
      const replacement = [5, ...encode(memory.length), ...memory];
      const result = new Uint8Array(start + replacement.length + bytes.length - end);
      result.set(bytes.subarray(0, start));
      result.set(replacement, start);
      result.set(bytes.subarray(end), start + replacement.length);
      return result;
    }
    offset = end;
  }
  throw new TypeError('Ruby WASM memory is missing');
}
