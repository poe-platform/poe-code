import assert from "node:assert/strict";
import { AsyncLocalStorage, createHook } from "node:async_hooks";
import test from "node:test";
import { DdConverter } from "./conversions.js";
import { parseDd } from "./options.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test("padding keeps pending promises bounded across output flushes", async () => {
  const plan = parseDd(["conv=block", "cbs=256"]);
  assert.ok(typeof plan !== "string");
  const stats = { inputFull: 0n, inputPartial: 0n, outputFull: 0n, outputPartial: 0n, truncated: 0n, bytes: 0n };
  let emitted = 0;
  const converter = new DdConverter(plan, stats, async chunk => {
    assert.deepEqual(chunk, Uint8Array.of(32));
    emitted++;
  }, 1, new AbortController().signal);
  const pending = new Set<number>();
  let peak = 0;
  const counting = new AsyncLocalStorage<boolean>();
  const hook = createHook({
    init(id, type) {
      if (type === "PROMISE" && counting.getStore()) {
        pending.add(id);
        peak = Math.max(peak, pending.size);
      }
    },
    promiseResolve(id) { pending.delete(id); },
  });
  hook.enable();
  try {
    await counting.run(true, async () => {
      await converter.push(bytes("\n"));
      await converter.finish();
    });
  } finally {
    hook.disable();
    counting.disable();
  }
  assert.equal(emitted, 256);
  assert.ok(peak < 32, `retained ${peak} pending promises while flushing padding`);
});

for (const size of [64, 4096]) {
  for (const [conversion, input, output, width, truncated] of [
    ["swab", "ab".repeat(size / 2), "ba".repeat(size / 2), 0, 0n],
    ["block", "a\n".repeat(size / 2), "a ".repeat(size / 2), 2, 0n],
    ["unblock", "a ".repeat(size / 2), "a\n".repeat(size / 2), 2, 0n],
    ["block,swab", "ba".repeat(size / 2), "ab".repeat(size / 2), size, 0n],
    ["unblock,swab", " a".repeat(size / 2), "a\n".repeat(size / 2), 2, 0n],
    ["block", "a\n", "a" + " ".repeat(size - 1), size, 0n],
    ["block", "a", "a" + " ".repeat(size - 1), size, 0n],
    ["unblock", " ".repeat(size - 1) + "a", " ".repeat(size - 1) + "a\n", size, 0n],
    ["block", "a".repeat(size), "a", 1, 1n],
    ["unblock", " ".repeat(size), "\n", size, 0n],
  ] as const) {
    test(`${conversion} buffers ${size} bytes without scheduling work per byte (input ${input.length}, cbs ${width})`, async () => {
      const plan = parseDd([`conv=${conversion}`, ...(width ? [`cbs=${width}`] : [])]);
      assert.ok(typeof plan !== "string");
      const stats = { inputFull: 0n, inputPartial: 0n, outputFull: 0n, outputPartial: 0n, truncated: 0n, bytes: 0n };
      const chunks: Uint8Array[] = [];
      const converter = new DdConverter(plan, stats, async chunk => { chunks.push(chunk.slice()); }, size + 1, new AbortController().signal);
      const source = bytes(input);
      let promises = 0;
      const counting = new AsyncLocalStorage<boolean>();
      const hook = createHook({ init(_id, type) { if (type === "PROMISE" && counting.getStore()) promises++; } });
      hook.enable();
      try {
        await counting.run(true, async () => {
          await converter.push(source);
          await converter.finish();
        });
      } finally {
        hook.disable();
        counting.disable();
      }
      assert.deepEqual(new Uint8Array(Buffer.concat(chunks)), bytes(output));
      assert.equal(stats.truncated, truncated);
      assert.ok(promises < 64, `created ${promises} promises for buffered conversion`);
    });
  }
}

for (const chunkSize of [1, 2, 5]) {
  for (const [conversion, input, output, truncated] of [
    ["swab,ucase", "abcde", "BADCE", 0n],
    ["block", "abcdef\nx\nyz", "abcx  yz ", 1n],
    ["unblock", "a  b c   d ", "a\nb c\n\nd\n", 0n],
    ["block,swab", "badc\nx", "abc", 1n],
    ["unblock,swab", " a b c", "a b\n c\n", 0n],
    ["ebcdic", "A\n", Uint8Array.of(193, 64, 64), 0n],
  ] as const) {
    test(`${conversion} preserves bytes and backpressure with ${chunkSize}-byte output chunks`, async () => {
      const plan = parseDd([`conv=${conversion}`, "cbs=3"]);
      assert.ok(typeof plan !== "string");
      const stats = { inputFull: 0n, inputPartial: 0n, outputFull: 0n, outputPartial: 0n, truncated: 0n, bytes: 0n };
      const chunks: Uint8Array[] = [];
      let writing = false;
      const converter = new DdConverter(plan, stats, async chunk => {
        assert.equal(writing, false, "writes must be serialized");
        writing = true;
        const original = chunk.slice();
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.deepEqual(chunk, original, "pending output must not be overwritten");
        chunks.push(original);
        writing = false;
      }, chunkSize, new AbortController().signal);
      const source = bytes(input);
      for (let offset = 0; offset < source.length; offset += 3) await converter.push(source.subarray(offset, offset + 3));
      await converter.finish();
      const expected = typeof output === "string" ? bytes(output) : output;
      assert.deepEqual(new Uint8Array(Buffer.concat(chunks)), expected);
      assert.equal(stats.truncated, truncated);
    });
  }
}

for (const [conversion, input, finish] of [
  ["swab", "abcd", false],
  ["block", "a\n", false],
  ["unblock", "  a", false],
  ["block", "a", true],
  ["swab", "a", true],
] as const) {
  test(`${conversion} propagates output failure during ${finish ? "finish" : "push"}`, async () => {
    const plan = parseDd([`conv=${conversion}`, "cbs=8"]);
    assert.ok(typeof plan !== "string");
    const stats = { inputFull: 0n, inputPartial: 0n, outputFull: 0n, outputPartial: 0n, truncated: 0n, bytes: 0n };
    const reason = new Error("output failed");
    let fail = !finish, failures = 0;
    const converter = new DdConverter(plan, stats, async () => {
      if (fail) { failures++; throw reason; }
    }, 2, new AbortController().signal);
    if (finish) {
      await converter.push(bytes(input));
      fail = true;
      await assert.rejects(converter.finish(), error => error === reason);
    } else await assert.rejects(converter.push(bytes(input)), error => error === reason);
    assert.equal(failures, 1);
  });
}
