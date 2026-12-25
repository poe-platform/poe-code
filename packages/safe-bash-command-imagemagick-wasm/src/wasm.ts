/** Trap cancelled CPU work even when Bun cannot terminate a tight Wasm loop. */
export function interruptImageMagickLoops(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const unsupported = (): never => { throw new TypeError('Unsupported ImageMagick WASM instruction or module layout'); };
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
  // The media worker returns -1 from the clock import after cancellation.
  // Reuse the side-effect-free clock import without shifting function indices,
  // exports, tables, data relocations or the imported memory's limits.
  const imports = sections.find(section => section.id === 2) ?? unsupported();
  offset = imports.begin;
  const importCount = uint();
  const name = () => {
    const size = uint(), begin = offset;
    offset += size;
    if (offset > imports.end) unsupported();
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(begin, offset));
  };
  let check = -1, functionsImported = 0, checkType = -1;
  for (let index = 0; index < importCount; index++) {
    const module = name(), field = name();
    const kind = bytes[offset++];
    if (kind === 0) {
      const type = uint();
      if (module === 'env' && field === 'emscripten_get_now') { check = functionsImported; checkType = type; }
      functionsImported++;
    } else if (kind === 2) {
      const flags = uint();
      if (flags > 3) unsupported();
      uint(); if (flags & 1) uint();
    } else unsupported();
  }
  if (offset !== imports.end) unsupported();
  if (check < 0) unsupported();
  const types = sections.find(section => section.id === 1) ?? unsupported();
  offset = types.begin;
  const count = uint();
  if (checkType >= count) unsupported();
  for (let index = 0; index < count; index++) {
    if (bytes[offset++] !== 0x60) unsupported();
    const parameters = uint();
    offset += parameters;
    const results = uint();
    if (index === checkType && (parameters !== 0 || results !== 1 || bytes[offset] !== 0x7c)) unsupported();
    offset += results;
  }
  if (offset !== types.end) unsupported();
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
    [0x23], encode(fuel), [0x45, 0x04, 0x40, 0x10], encode(check),
    // f64.const 0; f64.lt; if; unreachable; end. A Wasm trap is not a
    // C++ exception, so ImageMagick and its delegates cannot resume execution.
    [0x44, 0, 0, 0, 0, 0, 0, 0, 0, 0x63, 0x04, 0x40, 0, 0x0b,
      0x41, 0x80, 0x20, 0x24], encode(fuel), [0x0b],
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
      } else if ([12, 13, 16, 18, 32, 33, 34, 35, 36, 37, 38, 63, 64, 210].includes(op)) uint();
      else if (op === 14) { const labels = uint(); for (let label = 0; label <= labels; label++) uint(); }
      else if (op === 17 || op === 19) { uint(); uint(); }
      else if (op === 28) { const types = uint(); for (let type = 0; type < types; type++) leb(); }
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
      } else if (![0, 1, 5, 11, 15, 26, 27, 209].includes(op) && !(op >= 69 && op <= 196)) throw new TypeError(`Unsupported ImageMagick WASM opcode ${op} at ${offset - 1}`);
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
