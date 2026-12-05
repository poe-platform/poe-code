import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import factory from "./native/bz2.js";
import type { RawCodecModule } from "./native/types.js";

function create(decode = false, level = 9, small = false): RawCodecModule {
  const module = factory({ fd_prestat_get: () => 8 });
  module._initialize?.();
  assert.equal(module.bridge_create(Number(decode), level, 0, 23, Number(small)), 0);
  return module;
}

function convert(module: RawCodecModule, input: Uint8Array, capacity: number): Buffer {
  let offset = 0;
  const chunks: Uint8Array[] = [];
  for (let steps = 0; steps < 100000; steps++) {
    const chunk = input.subarray(offset, offset + 65536);
    new Uint8Array(module.memory.buffer, module.bridge_input(), chunk.length).set(chunk);
    const status = module.bridge_step(module.bridge_input(), chunk.length, module.bridge_output(), capacity, Number(offset + chunk.length === input.length));
    offset += module.bridge_consumed();
    chunks.push(new Uint8Array(module.memory.buffer, module.bridge_output(), module.bridge_produced()).slice());
    if (status === 1) { assert.equal(offset, input.length); return Buffer.concat(chunks); }
    assert.ok(status === 2 || status === 3, `codec status ${status}`);
  }
  assert.fail("codec failed to finish");
}

// Captured from the production C bridge, which flushes every 64 KiB.
for (const [size, digest] of [
  [0, "d3dda84eb03b9738d118eb2be78e246106900493c0ae07819ad60815134a8058"],
  [255, "40106bf65f4803c43dc0952e3c8839d0ed4bbd54be2eda3eb56f11a6df5388b0"],
  [65535, "d75912e1df9b7d0c8f49ba0c062ede131fcb31832566709f88ccef17caea91f7"],
  [65536, "0fc05184921003e4744b6bb8579a6350e3e66cbd43ecb56b4097fca4e69a8878"],
  [65537, "b953fc67219dcf5618d150c31b9783a898b94f24a113ea8906cdb5774c922206"],
  [131073, "baee32753685918cb375d6bf0ca862ddd213a0394a8ae90672452ed5ce3beb54"],
] as const) {
  test(`bzip2 preserves production block bytes for ${size} bytes`, () => {
    const input = Uint8Array.from({ length: size }, (_, i) => (i * 31 + (i >>> 8)) % 251);
    const encoder = create();
    let encoded: Buffer;
    try {
      encoded = convert(encoder, input, 7);
      assert.equal(createHash("sha256").update(encoded).digest("hex"), digest);
    } finally { encoder.bridge_destroy(); }
    assert.equal(encoder.bridge_used(), 0);
    for (const small of [false, true]) {
      const decoder = create(true, 9, small);
      try { assert.deepEqual(convert(decoder, encoded, 4096), Buffer.from(input)); }
      finally { decoder.bridge_destroy(); }
      assert.equal(decoder.bridge_used(), 0);
    }
  });
}

test("bzip2 runs in isolated WebAssembly instances and honors allocation limits", () => {
  const first = create();
  const second = create();
  try {
    assert.ok(first.memory instanceof WebAssembly.Memory);
    assert.notEqual(first.memory, second.memory);
    assert.ok(first.bridge_used() > 0);
  } finally { first.bridge_destroy(); second.bridge_destroy(); }
  const limited = factory({ fd_prestat_get: () => 8 });
  limited._initialize?.();
  assert.equal(limited.bridge_create(0, 9, 1024, 23, 0), -2);
  assert.equal(limited.bridge_used(), 0);
  assert.equal(limited.bridge_create(0, 9, 65536, 23, 0), -2);
  assert.equal(limited.bridge_used(), 0);
  assert.ok(limited.bridge_peak() > 0, "failed initialization retains its allocation high-water mark");
  assert.equal(limited.bridge_create(0, 1, 0, 23, 0), 0);
  limited.bridge_destroy();
  assert.equal(limited.bridge_used(), 0);
});

test("bzip2 reports real corrupt headers, checksums, and truncated input", () => {
  // Independently generated with Python bz2.compress(bytes([0, 255, 128, 65, 0, 10])).
  const packed = Buffer.from("425a68393141592653590af90352000000c440c010200040000000a00030cd00c680171c5dc914e142402be40d48", "hex");
  const badHeader = Buffer.from(packed);
  badHeader[0] = 0;
  const badCrc = Buffer.from(packed);
  badCrc[10] = badCrc[10]! ^ 1;
  for (const [input, expected] of [[badHeader, -7], [badCrc, -6], [packed.subarray(0, -3), -4]] as const) {
    const decoder = create(true);
    try {
      let offset = 0;
      let status = 0;
      for (let step = 0; step < 3 && status >= 0; step++) {
        const remaining = input.subarray(offset);
        new Uint8Array(decoder.memory.buffer, decoder.bridge_input(), remaining.length).set(remaining);
        status = decoder.bridge_step(decoder.bridge_input(), remaining.length, decoder.bridge_output(), 65536, 1);
        offset += decoder.bridge_consumed();
      }
      assert.equal(status, expected);
    } finally { decoder.bridge_destroy(); }
    assert.equal(decoder.bridge_used(), 0);
  }
});
