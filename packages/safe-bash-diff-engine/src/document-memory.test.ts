import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { IndexedDocument, closeDocumentResources } from "./document.js";
import { Budget } from "./shared.js";

test("empty documents admit index scratch before allocating it", async t => {
  const reason = new Error("no memory available");
  const reserve = t.mock.fn(() => { throw reason; });
  const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} }, memoryBudget: { reserve },
  }, {});
  const document = new IndexedDocument(budget), source = toByteSource("");
  const allocate = t.mock.method(globalThis, "Uint8Array");
  try {
    await assert.rejects(document.load(source), error => error === reason);
    assert.deepEqual(reserve.mock.calls.map(call => call.arguments), [[12288]]);
    assert.equal(allocate.mock.callCount(), 0);
  } finally { await closeDocumentResources([document, budget]); }
});

for (const outcome of ["success", "source", "work", "cancel"] as const) {
  test(`index scratch retires after ${outcome} with exactly sufficient memory`, async t => {
    const controller = new AbortController(), reason = new Error(outcome);
    let live = 0, retired = false;
    const release = t.mock.fn(() => { live -= 12288; });
    const reserve = t.mock.fn((bytes: number) => {
      assert.equal(bytes, 12288);
      assert.equal(live, 0);
      live += bytes;
      return release;
    });
    const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} }, memoryBudget: { reserve },
    }, { maxWork: 1 });
    const document = new IndexedDocument(budget);
    const source = (async function* () {
      try {
        assert.equal(live, 12288);
        assert.equal(reserve.mock.callCount(), 1);
        if (outcome === "source") throw reason;
        if (outcome === "cancel") controller.abort(reason);
        yield outcome === "work" ? new Uint8Array(2) : new Uint8Array();
      } finally {
        await Promise.resolve();
        assert.equal(live, 12288, "scratch remains reserved through source retirement");
        retired = true;
      }
    })();
    try {
      if (outcome === "success") await document.load(source);
      else await assert.rejects(document.load(source), outcome === "work"
        ? { message: "work limit exceeded" } : error => error === reason);
      assert.equal(retired, true);
      assert.equal(live, 0);
      assert.equal(release.mock.callCount(), 1);
    } finally { await closeDocumentResources([document, budget]); }
    assert.equal(release.mock.callCount(), 1, "document cleanup must not release scratch twice");
  });
}

test("concurrent loaders reserve separate scratch and retain storage pages after loading", async () => {
  let live = 0;
  const reservations: { bytes: number; released: boolean }[] = [];
  const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) {
      live += bytes;
      const entry = { bytes, released: false };
      reservations.push(entry);
      return () => { assert.equal(entry.released, false); entry.released = true; live -= bytes; };
    } },
  }, {});
  const left = new IndexedDocument(budget), right = new IndexedDocument(budget);
  const gates = Array.from({ length: 2 }, () => {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
  });
  let enter!: () => void, started = 0;
  const entered = new Promise<void>(done => { enter = done; });
  const loads = [left, right].map((document, i) => document.load((async function* () {
    if (++started === 2) enter();
    await gates[i]!.promise;
    yield new TextEncoder().encode("line\n");
  })()));
  try {
    await entered;
    assert.equal(live, 2 * 12288);
    assert.deepEqual(reservations.map(entry => entry.bytes), [12288, 12288]);
    gates[0]!.resolve();
    await loads[0];
    assert.equal(reservations[0]!.released, true);
    assert.equal(reservations[1]!.released, false);
    assert.ok(reservations.slice(2).every(entry => entry.bytes === 16384 && !entry.released));
    assert.equal(live, 12288 + 2 * 16384);
    gates[1]!.resolve();
    await loads[1];
    assert.equal(reservations[1]!.released, true);
    assert.equal(live, 4 * 16384);
    assert.equal((await left.line(0)).end, 5);
    assert.equal((await right.line(0)).end, 5);
  } finally {
    for (const gate of gates) gate.resolve();
    await Promise.allSettled(loads);
    await closeDocumentResources([left, right, budget]);
  }
  assert.equal(live, 0);
});
