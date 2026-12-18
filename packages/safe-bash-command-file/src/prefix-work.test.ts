import assert from "node:assert/strict";
import test from "node:test";
import { fixtures } from "./fixtures.js";
import { run } from "./helpers.js";

for (const maxSteps of [8, 80]) {
  test(`retained input copying is admitted before allocation with ${maxSteps} steps`, async t => {
    const chunk = new Uint8Array(128).fill(65);
    let closed = false;
    const stdin = (async function* () {
      try { yield chunk; throw new Error("read after exhausted work allowance"); }
      finally { closed = true; }
    })();
    const allocations: number[] = [];
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        const bytes = Reflect.construct(target, args) as Uint8Array;
        allocations.push(bytes.length);
        return bytes;
      },
    }));
    const copies = t.mock.method(Uint8Array.prototype, "set");
    const result = await run(["-"], { limits: { maxSteps } }, { stdin });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /step limit exceeded/);
    assert.equal(closed, true);
    assert.ok(!allocations.includes(chunk.length), "must reject before retaining the input chunk");
    if (maxSteps === 8) assert.equal(copies.mock.callCount(), 0, "must reject before copying the signature");
  });
}

test("combining retained chunks admits the total copy before allocation", async t => {
  const chunk = new Uint8Array(40).fill(65);
  const allocations: number[] = [];
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      const bytes = Reflect.construct(target, args) as Uint8Array;
      allocations.push(bytes.length);
      return bytes;
    },
  }));
  const stdin = (async function* () { yield chunk; yield chunk; })();
  const result = await run(["-"], { limits: { maxSteps: 200 } }, { stdin });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /step limit exceeded/);
  assert.ok(!allocations.includes(80), "must reject before allocating the combined prefix");
});

test("within-budget text still classifies after retaining its complete prefix", async () => {
  const chunk = new Uint8Array(128).fill(65);
  const result = await run(["-"], { limits: { maxSteps: 512 } }, {
    stdin: (async function* () { yield chunk; })(),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/dev/stdin: ASCII text, with no line terminators\n");
});

test("conclusive PNG retains only its signature regardless of the first chunk size", async () => {
  for (const length of [128, 256, 512, 1024]) {
    const chunk = new Uint8Array(length);
    chunk.set(fixtures.find(value => value.name === "png")!.bytes);
    for (const split of [33, length]) {
      let closed = false;
      const stdin = (async function* () {
        try {
          yield chunk.subarray(0, split);
          throw new Error("read after conclusive signature");
        } finally { closed = true; }
      })();
      const result = await run(["-b", "--mime-type", "-"], { limits: { maxSteps: 128 } }, { stdin });
      assert.equal(result.exitCode, 0, `${length}/${split}: ${result.stderr}`);
      assert.equal(result.stdout, "image/png\n");
      assert.equal(closed, true);
    }
  }
});
