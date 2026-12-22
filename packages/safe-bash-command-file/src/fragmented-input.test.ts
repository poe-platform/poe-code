import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.js";

test("one-byte reads use bounded owned storage instead of an allocation per read", async t => {
  const borrowed = new Uint8Array(1).fill(65);
  let allocations = 0;
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      allocations++;
      return Reflect.construct(target, args);
    },
  }));
  const stdin = (async function* () {
    for (let index = 0; index < 8193; index++) yield borrowed;
    borrowed.fill(0);
  })();
  const result = await run(["-bi", "-"], {}, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "text/plain; charset=us-ascii\n");
  assert.ok(allocations < 32, `8193 one-byte reads allocated ${allocations} arrays`);
});

test("fragmented borrowed views preserve UTF-8 and omit unused page capacity", async () => {
  const bytes = new TextEncoder().encode("雪".repeat(2731));
  for (const width of [1, 17, 4095, 4096, 8192, bytes.length]) {
    const borrowed = new Uint8Array(width + 6);
    const stdin = (async function* () {
      try {
        yield new Uint8Array();
        for (let offset = 0; offset < bytes.length; offset += width) {
          const part = bytes.subarray(offset, offset + width);
          borrowed.fill(0);
          borrowed.set(part, 3);
          yield borrowed.subarray(3, 3 + part.length);
        }
      } finally { borrowed.fill(0); }
    })();
    const result = await run(["-bi", "-"], {}, { stdin });
    assert.equal(result.exitCode, 0, `${width}: ${result.stderr}`);
    assert.equal(result.stdout, "text/plain; charset=utf-8\n", String(width));
  }
});

test("sniff cutoff copies only admitted bytes from a reused page", async () => {
  let closed = false;
  const borrowed = new Uint8Array(17).fill(65);
  const stdin = (async function* () {
    try { while (true) yield borrowed; }
    finally { borrowed.fill(0); closed = true; }
  })();
  const result = await run(["-bi", "-"], { limits: { maxSniffBytes: 4098 } }, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "text/plain; charset=us-ascii\n");
  assert.equal(closed, true);
});
