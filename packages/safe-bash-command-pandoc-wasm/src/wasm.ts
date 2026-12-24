/** Cap the module's own linear memory; a worker heap limit does not bound WASM. */
export function limitPandocMemory(bytes: Uint8Array, maxBytes: number): Uint8Array<ArrayBuffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 65536 || maxBytes > 2 ** 32 || maxBytes % 65536) {
    throw new RangeError('Pandoc memoryBytes must be a positive multiple of 65536, at most 4 GiB');
  }
  if (bytes.length < 8 || [0, 97, 115, 109, 1, 0, 0, 0].some((value, index) => bytes[index] !== value)) {
    throw new TypeError('Invalid Pandoc WASM module');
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
      if (read() !== 1) throw new TypeError('Pandoc requires exactly one WASM memory');
      const flags = read();
      if (flags !== 0 && flags !== 1) throw new TypeError('Unsupported Pandoc WASM memory');
      const initial = read();
      const maximum = Math.min(maxBytes / 65536, flags === 1 ? read() : 65536);
      if (offset !== end || initial > maximum) throw new RangeError('Pandoc memoryBytes is below the runtime minimum');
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
  throw new TypeError('Pandoc WASM memory is missing');
}

/** Bun cannot terminate a tight Wasm loop until it returns to JavaScript. */
export function interruptPandocLoops(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const unsupported = (): never => { throw new TypeError('Unsupported Pandoc WASI instruction or module layout'); };
  let offset = 8;
  const uint = (): number => {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const byte = bytes[offset++];
      if (byte === undefined || (shift === 28 && byte > 15)) return unsupported();
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    return unsupported();
  };
  const leb = () => {
    for (let count = 0; count < 10; count++) {
      const byte = bytes[offset++];
      if (byte === undefined) unsupported();
      if (!(byte! & 128)) return;
    }
    unsupported();
  };
  const encode = (value: number): number[] => {
    const result = [];
    do { const byte = value & 127; value >>>= 7; result.push(byte | (value ? 128 : 0)); } while (value);
    return result;
  };
  const join = (parts: readonly (Uint8Array | number[])[]): Uint8Array<ArrayBuffer> => {
    const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
    let position = 0;
    for (const part of parts) { result.set(part, position); position += part.length; }
    return result;
  };
  const sections = [];
  while (offset < bytes.length) {
    const id = bytes[offset++]!, size = uint(), begin = offset;
    offset += size;
    if (offset > bytes.length) unsupported();
    sections.push({ id, begin, end: offset, bytes: bytes.subarray(begin, offset) });
  }
  // Same private fuel-counter approach as the Python runtime. Pandoc has no
  // sched_yield import: clock_res_get(-1, 0) supplies a side-effect-free check
  // without shifting function indices, exports, tables or data relocations.
  // Read the import table directly: compiling the original module here would
  // compile the large runtime twice and block caller deadlines during startup.
  const imports = sections.find(section => section.id === 2) ?? unsupported();
  offset = imports.begin;
  const importCount = uint();
  const name = () => {
    const size = uint(), begin = offset;
    offset += size;
    if (offset > imports.end) unsupported();
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(begin, offset));
  };
  let check = -1;
  for (let index = 0; index < importCount; index++) {
    const module = name(), field = name();
    if (bytes[offset++] !== 0) unsupported();
    uint();
    if (module === 'wasi_snapshot_preview1' && field === 'clock_res_get') check = index;
  }
  if (offset !== imports.end) unsupported();
  if (check < 0) unsupported();
  let globals = sections.find(section => section.id === 6);
  if (!globals) {
    globals = { id: 6, begin: 0, end: 0, bytes: new Uint8Array() };
    const index = sections.findIndex(section => section.id > 6);
    sections.splice(index < 0 ? sections.length : index, 0, globals);
  }
  offset = globals.begin;
  const fuel = globals.end ? uint() : 0;
  globals.bytes = join([encode(fuel + 1), globals.end ? bytes.subarray(offset, globals.end) : [],
    [0x7f, 1, 0x41, 0x80, 0x20, 0x0b]]); // private mutable i32 = 4096
  const checkpoint = join([
    [0x23], encode(fuel), [0x41, 1, 0x6b, 0x24], encode(fuel),
    [0x23], encode(fuel), [0x45, 0x04, 0x40, 0x41, 0x7f, 0x41, 0, 0x10], encode(check),
    [0x1a, 0x41, 0x80, 0x20, 0x24], encode(fuel), [0x0b],
  ]);
  const code = sections.find(section => section.id === 10) ?? unsupported();
  offset = code.begin;
  const functions = uint(), bodies: (Uint8Array | number[])[] = [encode(functions)];
  for (let fn = 0; fn < functions; fn++) {
    const size = uint(), begin = offset, end = begin + size;
    if (end > code.end) unsupported();
    const locals = uint();
    for (let local = 0; local < locals; local++) { uint(); leb(); }
    const parts = [bytes.subarray(begin, offset), checkpoint];
    let copied = offset;
    while (offset < end) {
      const op = bytes[offset++]!;
      if (op === 2 || op === 3 || op === 4) {
        leb();
        if (op === 3) { parts.push(bytes.subarray(copied, offset), checkpoint); copied = offset; }
      } else if ([8, 12, 13, 16, 18, 32, 33, 34, 35, 36, 37, 38, 63, 64, 210].includes(op)) uint();
      else if (op === 14) { const labels = uint(); for (let label = 0; label <= labels; label++) uint(); }
      else if (op === 17 || op === 19) { uint(); uint(); }
      else if (op === 28) { const types = uint(); for (let type = 0; type < types; type++) leb(); }
      else if (op === 31) {
        leb();
        const catches = uint();
        for (let index = 0; index < catches; index++) {
          const kind = bytes[offset++]!;
          if (kind < 2) uint();
          else if (kind > 3) unsupported();
          uint();
        }
      }
      else if (op >= 40 && op <= 62) { uint(); uint(); }
      else if (op === 65 || op === 66 || op === 208) leb();
      else if (op === 67) offset += 4;
      else if (op === 68) offset += 8;
      else if (op === 252) {
        const extension = uint();
        if ([8, 10, 12, 14].includes(extension)) { uint(); uint(); }
        else if ([9, 11, 13, 15, 16, 17].includes(extension)) uint();
        else if (extension > 7) unsupported();
      } else if (op === 253) {
        const extension = uint();
        if (extension <= 11 || extension === 92 || extension === 93) { uint(); uint(); }
        else if (extension === 12 || extension === 13) offset += 16;
        else if (extension >= 21 && extension <= 34) offset++;
        else if (extension >= 84 && extension <= 91) { uint(); uint(); offset++; }
        else if (extension > 255) unsupported();
      } else if (![0, 1, 5, 10, 11, 15, 26, 27, 209].includes(op) && !(op >= 69 && op <= 196)) unsupported();
      if (offset > end) unsupported();
    }
    parts.push(bytes.subarray(copied, end));
    const body = join(parts);
    bodies.push(encode(body.length), body);
  }
  if (offset !== code.end) unsupported();
  code.bytes = join(bodies);
  return join([bytes.subarray(0, 8), ...sections.flatMap(section => [[section.id], encode(section.bytes.length), section.bytes])]);
}
