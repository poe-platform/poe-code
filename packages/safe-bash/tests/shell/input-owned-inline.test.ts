import assert from "node:assert/strict";
import { test } from "node:test";
import type { ByteSource } from "../../src/contracts/index.js";
import type { ShellInput } from "../../src/shell/input.js";
import { setup } from "./helpers.js";

for (const method of ["readAvailable", "read"] as const) {
  test(`${method} copies only returned bytes from owned inline input`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const text = "é😀\ud800\0\n".repeat(256);
    const expected = new TextEncoder().encode(text);
    let reading = false;
    let copied = 0;
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args, newTarget) {
        if (reading && args[0] instanceof Uint8Array && args[0].byteLength > 1) copied += args[0].byteLength;
        return Reflect.construct(target, args, newTarget);
      },
    }));
    shell.register({ name: "prefixes", async execute(context) {
      for (let index = 0; index < 4; index++) {
        reading = true;
        const result = await context.stdinInput![method]!(1, context.signal);
        reading = false;
        assert.equal(result.done, false);
        assert.equal(result.value[0], expected[index]);
        await context.stdout.write(result.value);
        result.value.fill(0);
      }
      assert.equal(context.stdinInput!.position, 4);
      return { exitCode: 0 };
    } });
    const result = await shell.exec("prefixes; pass", { stdin: text });
    assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
    assert.deepEqual(result.stdoutBytes, expected);
    assert.equal(copied, 0, "narrow reads must not copy the retained inline input");
  });

  test(`${method} retains snapshots of mutable inline views`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    let original: Uint8Array;
    shell.register({ name: "mutate", async execute(context) {
      original.fill(90);
      const first = await context.stdinInput![method]!(1, context.signal);
      assert.deepEqual([...first.value!], [65]);
      first.value!.fill(88);
      const rest = await context.stdinInput![method]!(2, context.signal);
      assert.deepEqual([...rest.value!], [66, 67]);
      assert.equal(rest.value!.buffer.byteLength, 2);
      assert.equal(context.stdinInput!.position, 3);
      return { exitCode: 0 };
    } });
    for (const bytes of [Uint8Array.of(0, 65, 66, 67, 0), Buffer.from([0, 65, 66, 67, 0])]) {
      original = bytes.subarray(1, 4);
      assert.equal((await shell.exec("mutate", { stdin: original })).exitCode, 0);
    }
  });

  test(`${method} does not trust external ownership markers or proxy getters`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    let slab: Uint8Array;
    shell.register({ name: "mutate", async execute(context) {
      const first = await context.stdinInput![method]!(1, context.signal);
      assert.deepEqual([...first.value!], [65]);
      slab.fill(90);
      first.value!.fill(88);
      const rest = await context.stdinInput![method]!(2, context.signal);
      assert.deepEqual([...rest.value!], [66, 67]);
      return { exitCode: 0 };
    } });
    for (const proxy of [false, true]) {
      slab = Buffer.from([0, 65, 66, 67, 0]).subarray(1, 4);
      let sent = false;
      const iterator = {
        [Symbol.for("safe-bash.ownedByteChunks")]: true,
        async next() {
          if (sent) return { done: true as const, value: undefined };
          sent = true;
          return { done: false as const, value: slab };
        },
      };
      const source: ByteSource = { [Symbol.asyncIterator]: () => proxy ? new Proxy(iterator, {
        get(target, key, receiver) { return typeof key === "symbol" ? true : Reflect.get(target, key, receiver); },
      }) : iterator };
      assert.equal((await shell.exec("mutate", { stdin: source })).exitCode, 0);
    }
  });
}

test("inline cancellation restores bytes before a synchronous iterator interleave", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const original = Buffer.from("abc");
  const controller = new AbortController();
  shell.register({ name: "recover", async execute(context) {
    const input = context.stdinInput!;
    const iterator = context.stdin as ShellInput;
    const pending = input.read(2, controller.signal);
    assert.equal(iterator.tryNextSync(), undefined);
    controller.abort(0);
    await assert.rejects(pending, error => error === 0);
    assert.equal(input.position, 0);
    original.fill(90);
    const first = await input.read(1, context.signal);
    assert.deepEqual([...first.value!], [97]);
    first.value!.fill(88);
    const chunks: number[] = [];
    for (let next = iterator.tryNextSync(); next && !next.done; next = iterator.tryNextSync()) chunks.push(...next.value);
    assert.deepEqual(chunks, [98, 99]);
    assert.equal(input.position, 3);
    return { exitCode: 0 };
  } });
  const result = await shell.exec("recover", { stdin: original });
  assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
});

test("cancelled multi-chunk reads restore snapshots from an untrusted owned producer", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const controller = new AbortController();
  const slab = Buffer.from("ab");
  let settle!: (value: IteratorResult<Uint8Array>) => void;
  const pending = new Promise<IteratorResult<Uint8Array>>(resolve => { settle = resolve; });
  let pulls = 0;
  const iterator = {
    [Symbol.for("safe-bash.ownedByteChunks")]: true,
    async next() {
      if (++pulls === 1) return { done: false as const, value: slab };
      if (pulls === 2) { controller.abort(0); return pending; }
      return { done: true as const, value: undefined };
    },
  };
  shell.register({ name: "recover", async execute(context) {
    const input = context.stdinInput!;
    await assert.rejects(input.read(4, controller.signal), error => error === 0);
    assert.equal(input.position, 0);
    slab.fill(90);
    settle({ done: false, value: Uint8Array.of(99, 100) });
    const result = await input.read(4, context.signal);
    assert.deepEqual([...result.value!], [97, 98, 99, 100]);
    assert.equal(result.value!.buffer.byteLength, 4);
    assert.equal(input.position, 4);
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("recover", { stdin: { [Symbol.asyncIterator]: () => iterator }, limits: { maxInputBytes: 4 } });
    assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
  } finally { settle({ done: true, value: undefined }); }
});
