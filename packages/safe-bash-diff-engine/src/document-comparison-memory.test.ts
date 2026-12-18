import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorageCache } from "@poe-code/safe-fs/storage";
import { toByteSource } from "safe-bash-contracts";
import { IndexedDocument, closeDocumentResources } from "./document.js";
import { Budget } from "./shared.js";

function fixture() {
  const controller = new AbortController();
  const memory = {
    live: 0, limit: Infinity,
    reservations: [] as { bytes: number; released: boolean }[],
    reserve(bytes: number) {
      if (this.live + bytes > this.limit) throw new Error("memory exhausted");
      this.live += bytes;
      const entry = { bytes, released: false };
      this.reservations.push(entry);
      return () => {
        assert.equal(entry.released, false, "release each reservation exactly once");
        entry.released = true;
        this.live -= bytes;
      };
    },
  };
  const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} }, memoryBudget: memory,
  }, {});
  return { memory, budget, controller };
}

test("four short lines retain eight admitted bytes until close", async () => {
  const { memory, budget } = fixture(), document = new IndexedDocument(budget);
  try {
    await document.load(toByteSource("a\nb\nc\nd\n"));
    assert.equal(memory.live, 32768);
    for (let i = 0; i < 4; i++) {
      assert.equal(await document.equal(i, document, i), true);
      assert.equal(memory.live, 32768 + 2 * (i + 1));
    }
    const reservations = memory.reservations.length;
    assert.equal(await document.equal(0, document, 0), true);
    assert.equal(memory.reservations.length, reservations, "cache hits do not reserve again");
  } finally { await document.close(); await budget.close(); }
  await document.close();
  assert.equal(memory.live, 0);
  assert.ok(memory.reservations.every(entry => entry.released));
});

test("documents share admission and never cache a rejected payload", async t => {
  const { memory, budget } = fixture(), left = new IndexedDocument(budget), right = new IndexedDocument(budget);
  try {
    await left.load(toByteSource("a\n")); await right.load(toByteSource("a\n"));
    await left.line(0); await right.line(0);
    const pages = memory.live;
    memory.limit = pages + 2;
    await assert.rejects(left.equal(0, right, 0), { message: "memory exhausted" });
    assert.equal(memory.live, pages + 2, "only the first document can retain its payload");
    const leftRead = t.mock.method(left.data, "read"), rightRead = t.mock.method(right.data, "read");
    memory.limit += 2;
    assert.equal(await left.equal(0, right, 0), true);
    assert.equal(leftRead.mock.callCount(), 0);
    assert.equal(rightRead.mock.callCount(), 1, "rejected payload must be read again");
    assert.equal(memory.live, pages + 4);
  } finally { await closeDocumentResources([left, right]); await budget.close(); }
  assert.equal(memory.live, 0);
});

test("512 comparison entries retire on eviction and exclude lines longer than 128 bytes", async t => {
  const { memory, budget } = fixture(), document = new IndexedDocument(budget);
  try {
    await document.load(toByteSource(("x".repeat(127) + "\n").repeat(513) + "x".repeat(129)));
    const pages = memory.live;
    for (let i = 0; i < 512; i++) assert.equal(await document.equal(i, document, i), true);
    assert.equal(memory.live, pages + 65536);
    const retained = memory.reservations.filter(entry => entry.bytes === 128 && !entry.released);
    assert.equal(retained.length, 512);
    assert.equal(await document.equal(512, document, 512), true);
    assert.equal(retained[0]!.released, true);
    assert.equal(retained.filter(entry => entry.released).length, 1);
    assert.equal(memory.live, pages + 65536);
    const read = t.mock.method(document.data, "read");
    assert.equal(await document.equal(513, document, 513), true);
    assert.equal(await document.equal(513, document, 513), true);
    assert.equal(read.mock.callCount(), 4);
    assert.equal(memory.live, pages + 65536);
  } finally { await document.close(); await budget.close(); }
  assert.equal(memory.live, 0);
});

for (const outcome of ["cancel", "checkpoint", "close"] as const) {
  test(`cached payloads retire after ${outcome} failure`, async t => {
    const { memory, budget, controller } = fixture(), document = new IndexedDocument(budget);
    const reason = new Error(outcome);
    try {
      await document.load(toByteSource("a\n"));
      if (outcome !== "close") {
        t.mock.method(budget, "checkpoint", () => {
          if (outcome === "cancel") controller.abort(reason);
          throw reason;
        });
        await assert.rejects(document.equal(0, document, 0), error => error === reason);
      } else {
        assert.equal(await document.equal(0, document, 0), true);
        const close = document.data.close.bind(document.data);
        t.mock.method(document.data, "close", async () => { await close(); throw reason; });
      }
      assert.equal(memory.live, 32770);
    } finally {
      if (outcome === "close") {
        await assert.rejects(document.close(), AggregateError);
        await assert.rejects(document.close(), AggregateError);
        await budget.close();
      } else { await document.close(); await budget.close(); }
    }
    assert.equal(memory.live, 0);
  });
}

test("shared page cache bypasses private payload retention", async t => {
  const { memory, budget } = fixture(), cache = new PagedStorageCache(2);
  const document = new IndexedDocument({ context: budget.context, documentCache: cache,
    step: budget.step.bind(budget), checkpoint: budget.checkpoint.bind(budget) });
  try {
    await document.load(toByteSource("a\n"));
    const read = t.mock.method(document.data, "read");
    assert.equal(await document.equal(0, document, 0), true);
    const live = memory.live;
    assert.equal(await document.equal(0, document, 0), true);
    assert.equal(read.mock.callCount(), 4);
    assert.equal(memory.live, live);
    assert.ok(memory.reservations.filter(entry => entry.bytes === 2).every(entry => entry.released));
  } finally { await document.close(); await budget.close(); }
  assert.equal(memory.live, 0);
});

test("a comparison finishing after close cannot retain new payloads", async t => {
  const { memory, budget } = fixture(), left = new IndexedDocument(budget), right = new IndexedDocument(budget);
  try {
    await left.load(toByteSource("a\n")); await right.load(toByteSource("a\n"));
    const read = right.data.read.bind(right.data);
    t.mock.method(right.data, "read", async (position: number, length: number) => {
      const bytes = await read(position, length);
      await closeDocumentResources([left, right]);
      return bytes;
    });
    await left.equal(0, right, 0);
    assert.equal(memory.live, 0);
  } finally { await closeDocumentResources([left, right]); await budget.close(); }
});
