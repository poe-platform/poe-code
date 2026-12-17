import assert from "node:assert/strict";
import test from "node:test";
import { createCodec, loadRawCodecFactory } from "./codec-loader.js";
import type { RawCodecModule } from "./native/types.js";
import type { BoundedCodec } from "./bounded-codec.js";

function run(codec: BoundedCodec, input: Uint8Array): Buffer {
  const chunks: Uint8Array[] = [];
  let consumed = 0;
  for (let steps = 0; steps < 1000; steps++) {
    const output = new Uint8Array(65536);
    const result = codec.step(input.subarray(consumed, consumed + 65536), output, consumed + 65536 >= input.length);
    consumed += result.consumed;
    chunks.push(output.subarray(0, result.produced));
    if (result.status === "end") {
      assert.equal(consumed, input.length);
      return Buffer.concat(chunks);
    }
  }
  throw new Error("codec made no progress");
}

test("XZ grows isolated linear memories and refreshes views for encoding and decoding", async context => {
  context.mock.method(Int8Array.prototype, "set", () => { assert.fail("linear growth must not copy the old heap"); });
  const factory = await loadRawCodecFactory("xz");
  const modules: RawCodecModule[] = [];
  const signal = new AbortController().signal;
  const options = { format: "xz", level: 6, decompress: false } as const;
  const wrap = (wasi: Parameters<typeof factory>[0]) => {
    const module = factory(wasi);
    assert.ok(module.memory instanceof WebAssembly.Memory);
    assert.ok(module.memory.buffer.byteLength < 2 * 1024 * 1024, "no pre-growth");
    modules.push(module);
    return module;
  };
  const a = await createCodec(options, signal, wrap);
  const b = await createCodec({ ...options, level: 1, xzFilters: ["delta:dist=4", "lzma2:preset=1"] }, signal, wrap);
  try {
    assert.notEqual(modules[0]!.memory, modules[1]!.memory);
    assert.ok(modules[0]!.memory.buffer.byteLength > 64 * 1024 * 1024);
    const plain = Uint8Array.from({ length: 131072 }, (_, index) => index % 251);
    const encoded = run(a, plain);
    a.close();
    assert.equal(modules[0]!.bridge_used(), 0);
    // Destroying one instance must not damage another instance's data or views.
    const filtered = run(b, plain.subarray(0, 4096));
    const decoder = await createCodec({ ...options, decompress: true }, signal, wrap);
    try { assert.deepEqual(run(decoder, encoded), Buffer.from(plain)); }
    finally { decoder.close(); }
    const filteredDecoder = await createCodec({ ...options, decompress: true }, signal, wrap);
    try { assert.deepEqual(run(filteredDecoder, filtered), Buffer.from(plain.subarray(0, 4096))); }
    finally { filteredDecoder.close(); }
  } finally { a.close(); b.close(); }
  for (const module of modules) assert.equal(module.bridge_used(), 0);
});

for (const allowed of [0, 1]) test(`XZ cleans partially initialized allocations after ${allowed} successful page grows`, async context => {
  const factory = await loadRawCodecFactory("xz");
  let module!: RawCodecModule;
  let attempts = 0;
  const grow = WebAssembly.Memory.prototype.grow;
  context.mock.method(WebAssembly.Memory.prototype, "grow", function(this: WebAssembly.Memory, pages: number) {
    if (attempts++ < allowed) return grow.call(this, pages);
    throw new RangeError("denied");
  });
  await assert.rejects(createCodec({ format: "xz", level: 6, decompress: false }, new AbortController().signal, wasi => {
    module = factory(wasi);
    return module;
  }), /initialization failed or memory limit exceeded/u);
  assert.ok(attempts > allowed);
  assert.equal(module.bridge_used(), 0);
});

test("XZ cancellation releases page-backed allocations", async () => {
  const factory = await loadRawCodecFactory("xz");
  const controller = new AbortController();
  let module!: RawCodecModule;
  const codec = await createCodec({ format: "xz", level: 1, decompress: false }, controller.signal, wasi => {
    module = factory(wasi);
    return module;
  });
  const reason = new Error("cancel XZ");
  controller.abort(reason);
  try { assert.throws(() => codec.step(Uint8Array.of(1), new Uint8Array(100), true), error => error === reason); }
  finally { codec.close(); }
  assert.equal(module.bridge_used(), 0);
});

for (const unavailable of [undefined, {}, { Memory: class { constructor() { throw new RangeError("unavailable"); } } }]) {
  test(`XZ retains its ArrayBuffer fallback with WebAssembly ${JSON.stringify(unavailable)}`, async context => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "WebAssembly")!;
    Object.defineProperty(globalThis, "WebAssembly", { ...original, value: unavailable });
    context.after(() => Object.defineProperty(globalThis, "WebAssembly", original));
    const options = { format: "xz", level: 1, decompress: false } as const;
    const signal = new AbortController().signal;
    const plain = Buffer.from("fallback memory grows and preserves XZ data\n".repeat(100));
    const encoder = await createCodec(options, signal);
    let encoded: Buffer;
    try { encoded = run(encoder, plain); } finally { encoder.close(); }
    const decoder = await createCodec({ ...options, decompress: true }, signal);
    try { assert.deepEqual(run(decoder, encoded), plain); } finally { decoder.close(); }
  });
}
