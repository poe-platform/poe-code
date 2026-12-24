import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { boundedCodec } from "./bounded-codec.js";
import { CodecReader } from "./codec.js";
import factory from "./native/bz2.js";
import type { RawCodecModule } from "./native/types.js";

function create(decode = false, level = 9, small = false): RawCodecModule {
  const module = factory({ fd_prestat_get: () => 8 });
  module._initialize?.();
  assert.equal(module.bridge_create(Number(decode), level, 0, 23, Number(small)), 0);
  return module;
}

function convert(module: RawCodecModule, input: Uint8Array, capacity: number, sizes = [65536]): Buffer {
  let offset = 0;
  let end = 0;
  let part = 0;
  const chunks: Uint8Array[] = [];
  for (let steps = 0; steps < 100000; steps++) {
    if (offset === end) end = Math.min(input.length, offset + sizes[part++ % sizes.length]!);
    const chunk = input.subarray(offset, end);
    new Uint8Array(module.memory.buffer, module.bridge_input(), chunk.length).set(chunk);
    const status = module.bridge_step(module.bridge_input(), chunk.length, module.bridge_output(), capacity, Number(offset + chunk.length === input.length));
    offset += module.bridge_consumed();
    chunks.push(new Uint8Array(module.memory.buffer, module.bridge_output(), module.bridge_produced()).slice());
    if (status === 1) { assert.equal(offset, input.length); return Buffer.concat(chunks); }
    assert.ok(status === 2 || status === 3, `codec status ${status}`);
  }
  assert.fail("codec failed to finish");
}

// Recorded from Python libbz2 at level 9, without transport-driven flushes.
for (const [size, digest] of [
  [0, "d3dda84eb03b9738d118eb2be78e246106900493c0ae07819ad60815134a8058"],
  [255, "40106bf65f4803c43dc0952e3c8839d0ed4bbd54be2eda3eb56f11a6df5388b0"],
  [65535, "d75912e1df9b7d0c8f49ba0c062ede131fcb31832566709f88ccef17caea91f7"],
  [65536, "0fc05184921003e4744b6bb8579a6350e3e66cbd43ecb56b4097fca4e69a8878"],
  [65537, "74108741aa40a6714ccf6a4060427f28b7d5d3deb0920e98e58ff1495a3ffabf"],
  [131073, "6fd81cba63bb53efb5e3e51ba4faff6ebc3b714170317543a69a8a13eb2758ef"],
] as const) {
  test(`bzip2 matches reference block bytes for ${size} bytes`, () => {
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

test("bzip2 level 9 preserves reference compression across regular and irregular input chunks", () => {
  const input = Buffer.from("0123456789 alpha beta gamma delta\n".repeat(8192)).subarray(0, 262144);
  // Recorded from Python bz2.compress(input, compresslevel=9): one block, 153 bytes.
  const expected = Buffer.from("425a68393141592653593b36f25c005a5a5980001040007fe036c64400300110028d190346991a09aaa20c8681ea6428d190346991a6d0550da0aa1948948b382a869d01543a82a8680aa1ca0aa1ac1543b41543bc1543c41543682a8710550c41543782a8670550f70550fd0550ca82a8620aa1882a8670550e20aa1882a86f0550d60aa19c15438a0aa1ca0aa1fc5dc914e14240ecdbc970", "hex");
  for (const [sizes, capacity] of [[[65536], 65536], [[1, 731, 32749, 65536], 7]] as const) {
    const encoder = create();
    try {
      assert.deepEqual(convert(encoder, input, capacity, [...sizes]), expected);
    } finally { encoder.bridge_destroy(); }
    assert.equal(encoder.bridge_used(), 0);
  }
  const decoder = create(true);
  try { assert.deepEqual(convert(decoder, expected, 4096, [1, 13, 71]), input); }
  finally { decoder.bridge_destroy(); }
});

test("bzip2 requests input after a compression block exactly drains the output buffer", () => {
  let seed = 1;
  // Fill a level-1 block with incompressible bytes, ending at its input boundary.
  const input = Uint8Array.from({ length: 99982 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  });
  const encoder = create(false, 1);
  const chunks: Uint8Array[] = [];
  try {
    let offset = 0, status = 3;
    for (let steps = 0; offset < input.length || status === 3; steps++) {
      assert.ok(steps < 20000, "block must finish draining");
      const chunk = input.subarray(offset, offset + 65536);
      new Uint8Array(encoder.memory.buffer, encoder.bridge_input(), chunk.length).set(chunk);
      status = encoder.bridge_step(encoder.bridge_input(), chunk.length, encoder.bridge_output(), 7, 0);
      offset += encoder.bridge_consumed();
      chunks.push(new Uint8Array(encoder.memory.buffer, encoder.bridge_output(), encoder.bridge_produced()).slice());
      assert.ok(status === 2 || status === 3, `codec status ${status}`);
    }
    assert.equal(offset, input.length);
    chunks.push(convert(encoder, new Uint8Array(), 7));
  } finally { encoder.bridge_destroy(); }
  const decoder = create(true);
  try { assert.deepEqual(convert(decoder, Buffer.concat(chunks), 4096), Buffer.from(input)); }
  finally { decoder.bridge_destroy(); }
});

for (const cancel of [false, true]) {
  test(`bzip2 streams full blocks with bounded memory and ${cancel ? "cancels before output" : "finishes at EOF"}`, async () => {
    const controller = new AbortController();
    const reason = { stop: "between bzip2 windows" };
    const pattern = Buffer.from("0123456789 alpha beta gamma delta\n");
    const input = Uint8Array.from({ length: 1024 * 1024 }, (_, i) => pattern[i % pattern.length]!);
    let pulls = 0, live = 0, peak = 0;
    let abort: ReturnType<typeof setImmediate> | undefined;
    const reader = new CodecReader((async function* () {
      for (let offset = 0; offset < input.length; offset += 65536) {
        pulls++;
        if (cancel && pulls === 1) abort = setImmediate(() => controller.abort(reason));
        yield input.subarray(offset, offset + 65536);
      }
    })(), controller.signal);
    const output = boundedCodec(reader, {
      format: "bzip2", decompress: false, level: 9,
      memoryBudget: { reserve(bytes) {
        live += bytes;
        peak = Math.max(peak, live);
        assert.ok(peak < 10 * 1024 * 1024, "level-9 storage remains bounded across blocks");
        return () => { live -= bytes; };
      } },
    }, controller.signal);
    try {
      if (cancel) {
        await assert.rejects(output.next(), error => error === reason);
        assert.ok(pulls < 14, "no-output work cooperates before filling a level-9 block");
      } else {
        const first = await output.next();
        assert.equal(first.done, false);
        assert.ok(pulls < 16, "a full block is published before EOF");
        const chunks = [first.value!];
        for await (const chunk of output) chunks.push(chunk);
        // Recorded from Python libbz2: two blocks totaling 299 bytes.
        assert.equal(createHash("sha256").update(Buffer.concat(chunks)).digest("hex"), "daf3caba4aac5f7a159b8ef7bda7f08623be65f16a03374c3d994a9fd7cc8d2e");
      }
    } finally {
      clearImmediate(abort);
      await output.return(undefined);
    }
    assert.equal(live, 0);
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
