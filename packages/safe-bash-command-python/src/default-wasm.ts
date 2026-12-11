// Embedded in the isolated worker, including when the command is bundled.
// The pinned CPython uses scalar Wasm and bulk memory. Fail closed on new ABIs.
export const defaultPythonWasmSource = String.raw`function boundPythonWasm(wasm) {
  const unsupported = () => { throw new Error('Unsupported Python WASI instruction or memory layout'); };
  let position = 8;
  function uint() {
    let value = 0, shift = 0, byte;
    do {
      if (position >= wasm.length || shift > 35) unsupported();
      byte = wasm[position++]; value += (byte & 127) * 2 ** shift; shift += 7;
    } while (byte & 128);
    return value;
  }
  function leb() {
    let count = 0;
    while (true) {
      if (position >= wasm.length || ++count > 10) unsupported();
      if (!(wasm[position++] & 128)) break;
    }
  }
  function encode(value) {
    const bytes = [];
    do { const byte = value & 127; value >>>= 7; bytes.push(byte | (value ? 128 : 0)); } while (value);
    return Uint8Array.from(bytes);
  }
  function join(parts) {
    const output = new Uint8Array(parts.reduce((size, bytes) => size + bytes.length, 0));
    let offset = 0;
    for (const bytes of parts) { output.set(bytes, offset); offset += bytes.length; }
    return output;
  }
  const sections = [];
  while (position < wasm.length) {
    const id = wasm[position++], size = uint(), begin = position;
    position += size;
    if (position > wasm.length) unsupported();
    sections.push({ id, begin, end: position, bytes: wasm.subarray(begin, position) });
  }
  // No new import or function indices: reuse the existing WASI sched_yield(): errno import.
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(wasm));
  if (imports.some(entry => entry.kind !== 'function')) unsupported();
  const yieldIndex = imports.findIndex(entry => entry.module === 'wasi_snapshot_preview1' && entry.name === 'sched_yield');
  if (yieldIndex < 0) unsupported();
  let globals = sections.find(section => section.id === 6);
  if (!globals) {
    globals = { id: 6, begin: 0, end: 0, bytes: new Uint8Array() };
    const index = sections.findIndex(section => section.id > 6);
    sections.splice(index < 0 ? sections.length : index, 0, globals);
  }
  position = globals.begin;
  const fuel = globals.end ? uint() : 0;
  const initial = Uint8Array.from([0x7f, 1, 0x41, 0x80, 0x20, 0x0b]); // mutable i32 = 4096
  globals.bytes = join([encode(fuel + 1), globals.end ? wasm.subarray(position, globals.end) : new Uint8Array(), initial]);
  // Charge function entries and loop back edges. Python cannot disable these
  // checkpoints; the counter lives in a private, unexported Wasm global.
  const checkpoint = join([
    [0x23], encode(fuel), [0x41, 1, 0x6b, 0x24], encode(fuel),
    [0x23], encode(fuel), [0x45, 0x04, 0x40, 0x10], encode(yieldIndex),
    [0x1a, 0x41, 0x80, 0x20, 0x24], encode(fuel), [0x0b],
  ]);
  const memory = sections.find(section => section.id === 5);
  if (!memory) unsupported();
  position = memory.begin;
  const count = uint(), flags = uint(), minimum = uint(), maximum = flags === 1 ? uint() : 4096;
  if (count !== 1 || flags > 1 || minimum > 4096 || position !== memory.end) unsupported();
  memory.bytes = join([[1, 1], encode(minimum), encode(Math.min(maximum, 4096))]);
  const code = sections.find(section => section.id === 10);
  if (!code) unsupported();
  position = code.begin;
  const functions = uint(), bodies = [encode(functions)];
  for (let fn = 0; fn < functions; fn++) {
    const size = uint(), begin = position, end = begin + size;
    const locals = uint();
    for (let local = 0; local < locals; local++) { uint(); leb(); }
    const parts = [wasm.subarray(begin, position), checkpoint];
    let copied = position;
    while (position < end) {
      const op = wasm[position++];
      if (op === 2 || op === 3 || op === 4) {
        leb();
        if (op === 3) { parts.push(wasm.subarray(copied, position), checkpoint); copied = position; }
      } else if ([12, 13, 16, 18, 32, 33, 34, 35, 36, 37, 38, 63, 64, 210].includes(op)) uint();
      else if (op === 14) { const labels = uint(); for (let label = 0; label <= labels; label++) uint(); }
      else if (op === 17 || op === 19) { uint(); uint(); }
      else if (op === 28) { const types = uint(); for (let type = 0; type < types; type++) leb(); }
      else if (op >= 40 && op <= 62) { uint(); uint(); }
      else if (op === 65 || op === 66 || op === 208) leb();
      else if (op === 67) position += 4;
      else if (op === 68) position += 8;
      else if (op === 252) {
        const extension = uint();
        if ([8, 10, 12, 14].includes(extension)) { uint(); uint(); }
        else if ([9, 11, 13, 15, 16, 17].includes(extension)) uint();
        else if (extension > 7) unsupported();
      } else if (![0, 1, 5, 11, 15, 26, 27, 209].includes(op) && !(op >= 69 && op <= 196)) unsupported();
      if (position > end) unsupported();
    }
    parts.push(wasm.subarray(copied, end));
    const body = join(parts);
    bodies.push(encode(body.length), body);
  }
  if (position !== code.end) unsupported();
  code.bytes = join(bodies);
  return join([wasm.subarray(0, 8), ...sections.flatMap(section => [[section.id], encode(section.bytes.length), section.bytes])]);
}`;
