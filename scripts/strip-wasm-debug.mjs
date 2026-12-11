import assert from "node:assert/strict";

export function stripWasmDebug(bytes) {
  assert.ok(bytes.subarray(0, 8).equals(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])), "Expected a WebAssembly module");
  const retained = [bytes.subarray(0, 8)];
  let cursor = 8;
  let removed = false;
  const size = limit => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      assert.ok(cursor < limit, "Truncated WebAssembly size");
      const byte = bytes[cursor++];
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) {
        assert.ok(value <= 0xffffffff, "Invalid WebAssembly size");
        return value;
      }
    }
    throw new Error("Invalid WebAssembly size");
  };
  while (cursor < bytes.length) {
    const start = cursor;
    const kind = bytes[cursor++];
    const length = size(bytes.length);
    const end = cursor + length;
    assert.ok(end <= bytes.length, "Truncated WebAssembly section");
    let debug = false;
    if (kind === 0) {
      const nameLength = size(end);
      assert.ok(cursor + nameLength <= end, "Truncated WebAssembly section name");
      debug = bytes.toString("utf8", cursor, cursor + nameLength).startsWith(".debug_");
    }
    if (debug) removed = true;
    else retained.push(bytes.subarray(start, end));
    cursor = end;
  }
  return removed ? Buffer.concat(retained) : bytes;
}
