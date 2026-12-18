import assert from "node:assert/strict";
import test from "node:test";

import { IndexedBinding, textToken } from "../../src/shell/arrays/bindings.js";
import { ArrayLedger, ArrayOwner } from "../../src/shell/arrays/ledger.js";
import { setup } from "./helpers.js";

for (const size of [2048, 2049, 8192]) {
  test(`short slices reuse index ordering for ${size} elements`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const original = IndexedBinding.prototype.indices;
    const sorts = new Map<IndexedBinding, number>();
    const reads: number[] = [];
    t.mock.method(IndexedBinding.prototype, "indices", async function (this: IndexedBinding, owner: ArrayOwner, signal: AbortSignal) {
      const before = owner.ledger.snapshot().used[6]!;
      const result = await original.call(this, owner, signal);
      if (owner.ledger.snapshot().used[6]! - before >= this.values.size) {
        sorts.set(this, (sorts.get(this) ?? 0) + 1);
      }
      const call = reads.length;
      reads.push(0);
      return new Proxy(result, {
        get(target, property, receiver) {
          if (typeof property === "string" && Number.isInteger(Number(property))) reads[call]!++;
          return Reflect.get(target, property, receiver);
        },
      });
    });
    const result = await shell.exec(`v=({1..${size}}); for ((i=${size}-8;i<${size};i++)); do x="\${v[@]:i:1}"; done; say "$x"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${size}\n`);
    assert.equal(result.stderr, "");
    for (const count of sorts.values()) assert.equal(count, 1, "unchanged array must only be ordered once");
    for (const count of reads) assert.ok(count <= 32, "short slices must not scan the entire sorted prefix");
  });
}

test("sparse slice ordering survives replacement, removal, insertion and recycling", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`
    v=([9007199254740993]=last [4096]=middle [0]=first)
    for ((i=0;i<3;i++)); do say "\${v[@]:1:1}" "\${v[@]: -1:1}"; done
    v[4096]=changed; say "\${v[@]:1:1}"
    unset 'v[4096]'; v[8192]=inserted; say "\${v[@]:1:2}"
    v=([8000]=reset); say "\${v[@]:1:1}"
    unset v; v[6000]=recycled; say "\${v[@]:1:1}"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "middle last\nmiddle last\nmiddle last\nchanged\ninserted last\nreset\nrecycled\n");
});

test("indexed ordering reuses bounded storage and invalidates same-size mutations", async t => {
  const ledger = new ArrayLedger(65536, 4096);
  const owner = ArrayOwner.create(ledger);
  t.after(() => owner.close());
  const binding = IndexedBinding.create(owner);
  const signal = new AbortController().signal;
  for (const index of [8192, 0, 4096]) binding.insert(index, await textToken(binding.owner, String(index), signal));
  const operation = ArrayOwner.create(ledger, owner);
  assert.deepEqual(await binding.indices(operation, signal), [0, 4096, 8192]);
  await operation.close();
  const before = ledger.snapshot().used;
  for (let i = 0; i < 5; i++) assert.deepEqual(await binding.indices(owner, signal), [0, 4096, 8192]);
  const after = ledger.snapshot().used;
  assert.equal(after[5], before[5], "repeated reads must not allocate another index list");
  assert.ok(after[6]! - before[6]! <= 100, "repeated reads must not re-sort");
  binding.remove(4096);
  binding.insert(2048, await textToken(binding.owner, "new", signal));
  assert.deepEqual(await binding.indices(owner, signal), [0, 2048, 8192]);
  await binding.release();
  await owner.close();
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});

test("index sorting remains cancellable and releases failed scratch storage", async t => {
  const ledger = new ArrayLedger(65536, 4096);
  const owner = ArrayOwner.create(ledger);
  t.after(() => owner.close());
  const binding = IndexedBinding.create(owner);
  const controller = new AbortController();
  for (let index = 255; index >= 0; index--) binding.insert(index * 4096, await textToken(binding.owner, "v", controller.signal));
  const before = ledger.snapshot().used.slice(0, 4);
  const original = ledger.checkpoint.bind(ledger);
  let checkpoints = 0;
  const reason = new Error("stop sorting");
  const checkpoint = t.mock.method(ledger, "checkpoint", (signal?: AbortSignal, units = 1) => {
    if (++checkpoints === 300) controller.abort(reason);
    return original(signal, units);
  });
  await assert.rejects(binding.indices(owner, controller.signal), error => error === reason);
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), before);
  checkpoint.mock.restore();
  const indices = await binding.indices(owner, new AbortController().signal);
  assert.equal(indices.length, 256);
  assert.equal(indices[0], 0);
  assert.equal(indices[255], 255 * 4096);
  await assert.rejects(binding.indices(owner, controller.signal), error => error === reason);
});
