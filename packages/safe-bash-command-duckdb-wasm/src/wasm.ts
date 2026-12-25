/** Bun cannot terminate a tight Wasm loop until it returns to JavaScript. */
export function interruptDuckdbLoops(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const unsupported = (): never => { throw new TypeError('Unsupported DuckDB WebAssembly instruction or module layout'); };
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
  // Reuse the upstream platform predicate for a sentinel cancellation call.
  // Side modules reuse getTempRet0, whose JavaScript binding also checkpoints.
  // Function/table indices and relocations stay unchanged.
  const imports = sections.find(section => section.id === 2) ?? unsupported();
  offset = imports.begin;
  const importCount = uint();
  const name = () => { const size = uint(), begin = offset; offset += size; return new TextDecoder().decode(bytes.subarray(begin, offset)); };
  let check = -1, temporaryReturn = -1, functionsImported = 0, globalsImported = 0;
  const limits = () => { const flags = uint(); uint(); if (flags & 1) uint(); };
  for (let index = 0; index < importCount; index++) {
    const module = name(), field = name(), kind = bytes[offset++];
    if (kind === 0) {
      uint();
      if (module === 'env' && field === 'duckdb_web_test_platform_feature') check = functionsImported;
      if (module === 'env' && field === 'getTempRet0') temporaryReturn = functionsImported;
      functionsImported++;
    } else if (kind === 1) { leb(); limits(); }
    else if (kind === 2) limits();
    else if (kind === 3) { leb(); offset++; globalsImported++; }
    else if (kind === 4) { uint(); uint(); }
    else unsupported();
  }
  const extension = check < 0;
  if (extension) check = temporaryReturn;
  if (offset !== imports.end || check < 0) unsupported();
  // The pinned Arrow C++ bridge drops map key/value field metadata on import.
  // Capture the C schema first, using the same host predicate and no new imports.
  let importSchema = -1, importRecordBatch = -1;
  const exports = sections.find(section => section.id === 7);
  if (!extension && exports) {
    offset = exports.begin;
    const count = uint();
    for (let index = 0; index < count; index++) {
      const field = name(), kind = bytes[offset++], fn = uint();
      if (kind === 0 && field === '_ZN5arrow12ImportSchemaEP11ArrowSchema') importSchema = fn;
      if (kind === 0 && field === '_ZN5arrow17ImportRecordBatchEP10ArrowArrayNSt3__210shared_ptrINS_6SchemaEEE') importRecordBatch = fn;
    }
  }
  let globals = sections.find(section => section.id === 6);
  if (!globals) {
    globals = { id: 6, begin: 0, end: 0, bytes: new Uint8Array() };
    const index = sections.findIndex(section => section.id > 6);
    sections.splice(index < 0 ? sections.length : index, 0, globals);
  }
  offset = globals.begin;
  const count = globals.end ? uint() : 0;
  const fuel = globalsImported + count;
  globals.bytes = join([encode(count + 1), globals.end ? bytes.subarray(offset, globals.end) : [],
    [0x7f, 1, 0x41, 0x80, 0x20, 0x0b]]); // private mutable i32 = 4096
  const checkpoint = join([
    [0x23], encode(fuel), [0x41, 1, 0x6b, 0x24], encode(fuel),
    [0x23], encode(fuel), [0x45, 0x04, 0x40], extension ? [] : [0x41, 0x7f], [0x10], encode(check),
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
    if (fn + functionsImported === importSchema) {
      // ImportSchema's arguments are the C++ return slot and ArrowSchema*.
      // ~pointer distinguishes this callback from feature probes and -1 checks.
      parts.push(join([[0x20, 1, 0x41, 0x7f, 0x73, 0x10], encode(check), [0x1a]]));
    }
    if (fn + functionsImported === importRecordBatch) {
      // ArrowArray pointers are aligned; tag bit 0 distinguishes batches from
      // schema callbacks while retaining the same imported host predicate.
      parts.push(join([[0x20, 1, 0x41, 1, 0x72, 0x41, 0x7f, 0x73, 0x10], encode(check), [0x1a]]));
    }
    let copied = offset;
    while (offset < end) {
      const op = bytes[offset++]!;
      if (op === 2 || op === 3 || op === 4 || op === 6) {
        leb();
        if (op === 3) { parts.push(bytes.subarray(copied, offset), checkpoint); copied = offset; }
      } else if ([7, 8, 9, 12, 13, 16, 18, 24, 32, 33, 34, 35, 36, 37, 38, 63, 64, 210].includes(op)) uint();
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
      } else if (![0, 1, 5, 10, 11, 15, 25, 26, 27, 209].includes(op) && !(op >= 69 && op <= 196)) unsupported();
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
