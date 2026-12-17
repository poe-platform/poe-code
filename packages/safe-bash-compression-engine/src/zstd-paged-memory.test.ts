import assert from "node:assert/strict";
import test from "node:test";
import { createCodec, loadRawCodecFactory, trainZstdDictionary } from "./codec-loader.js";
import type { RawCodecFactory, RawCodecModule } from "./native/types.js";

const signal = new AbortController().signal;
const dictionary = Uint8Array.from({ length: 2 * 1024 * 1024 }, (_, index) => index % 251);
const options = { format: "zstd", level: 3, decompress: false,
  zstd: { check: true, literals: 0, row: 0, window: 0, sizeHint: 0, dictionary },
} as const;

for (const patch of [false, true]) test(`dictionary pages refresh views and isolate instances (patch=${patch})`, async context => {
  const set = Int8Array.prototype.set;
  Int8Array.prototype.set = () => assert.fail("heap copied");
  context.after(() => { Int8Array.prototype.set = set; });
  const factory = await loadRawCodecFactory("zstd");
  const modules: RawCodecModule[] = [];
  const wrap: RawCodecFactory = (...args) => {
    const module = factory(...args);
    assert.ok(module.memory instanceof WebAssembly.Memory);
    modules.push(module);
    return module;
  };
  const selected = { ...options, zstd: { ...options.zstd, patch } };
  const encoder = await createCodec(selected, signal, wrap);
  const decoder = await createCodec({ ...selected, decompress: true }, signal, wrap);
  try {
    assert.notEqual(modules[0]!.memory, modules[1]!.memory);
    const input = dictionary.subarray(100, 60000);
    const encoded = new Uint8Array(65536);
    const result = encoder.step(input, encoded, true);
    assert.equal(result.status, "end");
    encoder.close();
    const output = new Uint8Array(65536);
    const decoded = decoder.step(encoded.subarray(0, result.produced), output, true);
    assert.equal(decoded.status, "end");
    assert.deepEqual(output.subarray(0, decoded.produced), input);
  } finally { encoder.close(); decoder.close(); }
  for (const module of modules) assert.equal(module.bridge_used(), 0);
});

test("ordinary and empty-dictionary factories keep their one-argument call", async () => {
  const factory = await loadRawCodecFactory("zstd");
  for (const dictionary of [undefined, new Uint8Array()]) {
    const codec = await createCodec({ ...options, zstd: { check: true, literals: 0, row: 0, window: 0, sizeHint: 0, ...(dictionary ? { dictionary } : {}) } }, signal, (...args) => {
      assert.equal(args.length, 1);
      const module = factory(...args);
      assert.ok(!(module.memory instanceof WebAssembly.Memory));
      return module;
    });
    codec.close();
  }
});

test("training uses pages without copying the heap", async context => {
  const set = Int8Array.prototype.set;
  Int8Array.prototype.set = () => assert.fail("heap copied");
  context.after(() => { Int8Array.prototype.set = set; });
  const samples = Array.from({ length: 64 }, (_, index) => new TextEncoder().encode(JSON.stringify({ index, message: "shared structured event payload", values: [index, index * 3] })));
  const result = await trainZstdDictionary(samples, 1024, 42, signal);
  assert.equal(new DataView(result.buffer, result.byteOffset).getUint32(4, true), 42);
});

for (const allowed of [0, 1]) test(`failed growth after ${allowed} grows frees dictionary allocations`, async context => {
  const factory = await loadRawCodecFactory("zstd");
  let module!: RawCodecModule;
  let attempts = 0;
  const grow = WebAssembly.Memory.prototype.grow;
  WebAssembly.Memory.prototype.grow = function(pages: number) {
    if (attempts++ < allowed) return grow.call(this, pages);
    throw new RangeError("denied");
  };
  context.after(() => { WebAssembly.Memory.prototype.grow = grow; });
  await assert.rejects(createCodec(options, signal, (...args) => (module = factory(...args))), /memory limit/);
  assert.ok(attempts > allowed);
  assert.equal(module.bridge_used(), 0);
});

for (const unavailable of [undefined, {}, { Memory: class { constructor() { throw new Error("denied"); } } }]) {
  test(`dictionary fallback with WebAssembly ${JSON.stringify(unavailable)}`, async context => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "WebAssembly")!;
    Object.defineProperty(globalThis, "WebAssembly", { ...original, value: unavailable });
    context.after(() => Object.defineProperty(globalThis, "WebAssembly", original));
    const encoder = await createCodec(options, signal);
    const decoder = await createCodec({ ...options, decompress: true }, signal);
    try {
      const input = dictionary.subarray(0, 1000);
      const encoded = new Uint8Array(65536), output = new Uint8Array(65536);
      const result = encoder.step(input, encoded, true);
      const decoded = decoder.step(encoded.subarray(0, result.produced), output, true);
      assert.equal(decoded.status, "end");
      assert.deepEqual(output.subarray(0, decoded.produced), input);
    } finally { encoder.close(); decoder.close(); }
  });
}

test("dictionary cancellation releases allocations", async () => {
  const factory = await loadRawCodecFactory("zstd");
  const controller = new AbortController();
  let module!: RawCodecModule;
  const codec = await createCodec(options, controller.signal, (...args) => (module = factory(...args)));
  const reason = new Error("cancel dictionary");
  controller.abort(reason);
  try { assert.throws(() => codec.step(dictionary.subarray(0, 10), new Uint8Array(100), true), error => error === reason); }
  finally { codec.close(); }
  assert.equal(module.bridge_used(), 0);
});

test("page-backed decoder retains its finite window limit", async () => {
  const encoder = await createCodec(options, signal);
  const decoder = await createCodec({ ...options, decompress: true, zstd: { ...options.zstd, memory: 1024 } }, signal);
  try {
    const encoded = new Uint8Array(65536);
    const result = encoder.step(dictionary.subarray(0, 60000), encoded, true);
    assert.throws(() => decoder.step(encoded.subarray(0, result.produced), new Uint8Array(1), true), /memory limit/);
  } finally { encoder.close(); decoder.close(); }
});
