import assert from "node:assert/strict";
import test from "node:test";

import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { ArrayFailure } from "../../src/shell/arrays/ledger.js";
import { StateMonitor } from "../../src/shell/arrays/state.js";
import { setup } from "./helpers.js";

for (const size of [1, 256]) {
  test(`long associative assignments do not copy ${size} unrelated keys`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const copy = IndexedBinding.prototype.copy;
    let copiedKeys = 0;
    t.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
      copiedKeys += this.keys.size;
      return copy.apply(this, args);
    });
    const result = await shell.exec(`
      declare -A a
      for ((i=0;i<${size};i++)); do a[k$i]=sibling$i; done
      key=${"x".repeat(4097)}
      for i in {1..10}; do a[$key]=$i; done
      a[$key]+=tail; a[\${key}new]=new
      say "\${#a[@]}" "\${a[$key]}" "\${a[\${key}new]}" "\${a[k0]}"
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${size + 2} 10tail new sibling0\n`);
    assert.equal(copiedKeys, 0);
  });
}

test("long associative updates preserve sibling records and insertion order", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  let binding: IndexedBinding | undefined;
  let siblings: Array<[unknown, unknown]> = [];
  const insert = IndexedBinding.prototype.insert;
  t.mock.method(IndexedBinding.prototype, "insert", function(this: IndexedBinding, ...args: Parameters<typeof insert>) {
    insert.apply(this, args);
    if (!binding && args[1]?.value === "right") {
      // eslint-disable-next-line @typescript-eslint/no-this-alias -- Observe identity without retaining the binding.
      binding = this;
      siblings = [0, 2].map(index => [this.keys.get(this.keyByIndex.get(index)!), this.values.get(index)]);
    }
  });
  shell.register({ name: "inspect", execute() {
    assert.ok(binding);
    for (const [offset, index] of [0, 2].entries()) {
      assert.equal(binding.keys.get(binding.keyByIndex.get(index)!), siblings[offset]![0]);
      assert.equal(binding.values.get(index), siblings[offset]![1]);
    }
    assert.deepEqual([...binding.keys.values()].map(key => key.text.value), ["first", "x".repeat(4097), "last", "x".repeat(4097) + "new"]);
    assert.deepEqual([...binding.values.keys()], [0, 1, 2, 3]);
    return { exitCode: 0 };
  } });
  const result = await shell.exec(`
    key=${"x".repeat(4097)}
    declare -A a
    a[first]=left; a[$key]=old; a[last]=right
    a[$key]=changed; a[\${key}new]=new
    inspect; say "\${a[@]}"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "left changed right new\n");
});

for (const existing of [false, true]) {
  for (const failure of ["allocation", "shared"] as const) {
    test(`long associative ${existing ? "replacement" : "insertion"} rolls back on ${failure} failure`, async t => {
      const { shell } = setup();
      let snapshot: IndexedBinding | undefined;
      let pending: Awaited<ReturnType<IndexedBinding["stageKeyIndex"]>>["pendingKey"];
      let staged = false;
      let checked = false;
      let armed = false;
      shell.register({ name: "arm", execute() { armed = true; return { exitCode: 0 }; } });
      const stage = IndexedBinding.prototype.stageKeyIndex;
      t.mock.method(IndexedBinding.prototype, "stageKeyIndex", async function(this: IndexedBinding, ...args: Parameters<typeof stage>) {
        const result = await stage.apply(this, args);
        if (!armed) return result;
        staged = true;
        pending = result.pendingKey;
        const keys = [...this.keys];
        const reverse = [...this.keyByIndex];
        const values = [...this.values];
        const maximum = this.maximum;
        if (failure === "shared") snapshot = this.retain();
        else {
          const reserve = this.owner.reserve;
          t.mock.method(this.owner, "reserve", function(this: IndexedBinding["owner"], ...reserveArgs: Parameters<typeof reserve>) {
            if (reserveArgs[0]?.slots === 1) throw new ArrayFailure("allocation refused");
            return reserve.apply(this, reserveArgs);
          });
        }
        shell.register({ name: "inspect", execute: () => {
          assert.deepEqual([...this.keys], keys);
          assert.deepEqual([...this.keyByIndex], reverse);
          assert.deepEqual([...this.values], values);
          assert.equal(this.maximum, maximum);
          if (pending) {
            assert.equal(pending.admission.released, true);
            assert.equal(pending.text.references, 0);
          }
          checked = true;
          return { exitCode: 0 };
        } });
        return result;
      });
      try {
        const result = await shell.exec(`
          key=${"x".repeat(4097)}
          declare -A a
          a[sibling]=keep
          ${existing ? "a[$key]=old" : ""}
          arm; a[$key]=changed
          inspect; say "\${#a[@]}" "\${a[@]}"
        `);
        assert.equal(staged, true);
        assert.equal(checked, true);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.ok(result.stderr.includes(failure === "shared" ? "stale binding" : "allocation refused"), result.stderr);
        assert.equal(result.stdout, existing ? "2 keep old\n" : "1 keep\n");
      } finally { await snapshot?.release(); await shell.dispose(); }
    });
  }
}

test("long associative writes copy shared snapshots once and then reuse the private binding", async t => {
  const { shell } = setup();
  let snapshot: IndexedBinding | undefined;
  let copiedKeys = 0;
  const copy = IndexedBinding.prototype.copy;
  t.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
    copiedKeys += this.keys.size;
    return copy.apply(this, args);
  });
  const prepare = StateMonitor.prototype.prepareTypedPublication;
  t.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function(this: StateMonitor, ...args: Parameters<typeof prepare>) {
    const result = await prepare.apply(this, args);
    const current = this.store?.get("a");
    if (args[0] === "a" && !snapshot && current?.get(1) === "old") snapshot = current.retain();
    return result;
  });
  shell.register({ name: "inspect", execute() {
    assert.ok(snapshot);
    assert.equal(snapshot.keys.size, 2);
    assert.equal(snapshot.keyByIndex.size, 2);
    assert.equal(snapshot.get(0), "keep");
    assert.equal(snapshot.get(1), "old");
    assert.equal(snapshot.maximum, 1);
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec(`
      key=${"x".repeat(4097)}
      declare -A a
      a[sibling]=keep; a[$key]=old
      a[$key]=changed; a[\${key}new]=new; a[$key]+=tail
      inspect; say "\${a[@]}"
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "keep changedtail new\n");
    assert.equal(copiedKeys, 2);
  } finally { await snapshot?.release(); await shell.dispose(); }
});
