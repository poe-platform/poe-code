import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes, toByteSource, type ByteSource } from "safe-bash-contracts";
import { decodeContent } from "./decode.js";

// Recorded DEFLATE representations of "hello\n" accepted by curl/libcurl 8.5.0.
const fixtures = {
  raw: "cb48cdc9c9e70200",
  zlib: "789ccb48cdc9c9e70200084b021f",
};

for (const [framing, hex] of Object.entries(fixtures)) {
  for (const size of [1, 3, Infinity]) test(`decode ${framing} DEFLATE in ${size}-byte chunks`, async () => {
    const bytes = Buffer.from(hex, "hex");
    const source = (async function* () {
      for (let offset = 0; offset < bytes.length; offset += size) {
        yield bytes.subarray(offset, offset + size);
      }
    })();
    const output: Uint8Array[] = [];
    for await (const chunk of decodeContent(source, "deflate", new AbortController().signal, 6)) output.push(chunk);
    assert.equal(Buffer.concat(output).toString(), "hello\n");
  });
}

for (const hex of ["", "78", "07", "cb48cdc9c9e702", "789ccb48cdc9c9e70200084b02", "789ccb48cdc9c9e70200084b021e"]) {
  test(`reject corrupt or truncated DEFLATE ${hex}`, async () => {
    await assert.rejects(collectBytes(decodeContent(toByteSource(Buffer.from(hex, "hex")), "deflate", new AbortController().signal, 100), {}), { exitCode: 61 });
  });
}

for (const [encoding, hex] of [
  ["gzip, deflate", "93efe6600003e6d31e674f9e7ccec4a0606065c606140100"],
  ["deflate, gzip", "1f8b08000000000000033bed71f6e4c9e74c0c00fd3da7e908000000"],
  ["deflate, deflate", "ab9873dae3ecc993cf991838bc99e401"],
] as const) test(`decode chained ${encoding}`, async () => {
  const source = toByteSource(Buffer.from(hex, "hex"));
  const output = await collectBytes(decodeContent(source, encoding, new AbortController().signal, 100, 2), {});
  assert.equal(Buffer.from(output).toString(), "hello\n");
});

for (const [encoding, hex, limit] of [
  ["deflate", "aba81805a360148c540000", 100],
  // The intermediate gzip representation is 26 bytes, despite a 6-byte final body.
  ["gzip, deflate", "93efe6600003e6d31e674f9e7ccec4a0606065c606140100", 25],
  ["deflate, deflate", "ab9873dae3ecc993cf991838bc99e401", 13],
] as const) test(`enforce ${limit}-byte limit on every ${encoding} layer`, async () => {
  await assert.rejects(collectBytes(decodeContent(toByteSource(Buffer.from(hex, "hex")), encoding, new AbortController().signal, limit), {}), { exitCode: 63 });
});

test("reject excessive encoding depth before reading the body", async () => {
  const source = (async function* () { assert.fail("must not read body"); yield new Uint8Array(); })();
  await assert.rejects(collectBytes(decodeContent(source, "deflate, identity, gzip", new AbortController().signal, 100, 2), {}), { exitCode: 61 });
});

for (const prefix of ["cb", "cb48cdc9"]) test(`cancel while reading DEFLATE after ${prefix}`, async () => {
  const controller = new AbortController();
  const reason = new Error("caller cancelled");
  let closed = 0;
  let reads = 0;
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() {
      if (reads++ === 0) return { done: false, value: Buffer.from(prefix, "hex") };
      controller.abort(reason);
      return new Promise(() => {});
    },
    async return() { closed++; return { done: true, value: undefined }; },
  }; } };
  await assert.rejects(collectBytes(decodeContent(source, "deflate", controller.signal, 100), {}), error => error === reason);
  assert.equal(closed, 1);
});

test("preserve source errors during DEFLATE framing detection", async () => {
  const failure = new Error("connection lost");
  let closed = 0;
  const source = (async function* () {
    try { yield Uint8Array.of(0x78); throw failure; }
    finally { closed++; }
  })();
  await assert.rejects(collectBytes(decodeContent(source, "deflate", new AbortController().signal, 100), {}), error => error === failure);
  assert.equal(closed, 1);
});

test("DEFLATE streams output before EOF and closes on early consumer return", async () => {
  let closed = 0;
  let finish!: () => void;
  const remaining = new Promise<void>(resolve => { finish = resolve; });
  // A non-final 4 KiB stored block; EOF arrives only after output is consumed.
  const block = new Uint8Array(4101).fill(97);
  block.set([0, 0, 16, 255, 239]);
  const source = (async function* () {
    try {
      yield new Uint8Array();
      yield block;
      await remaining;
      yield Uint8Array.of(3, 0);
    } finally { closed++; }
  })();
  const decoded = decodeContent(source, "deflate", new AbortController().signal, Infinity)[Symbol.asyncIterator]();
  const first = await decoded.next();
  assert.ok(first.value!.length > 0);
  assert.ok(first.value!.every((byte: number) => byte === 97));
  assert.equal(closed, 0);
  finish();
  await decoded.return?.();
  assert.equal(closed, 1);
});
