import assert from "node:assert/strict";
import test from "node:test";
import { IndexedBinding, textToken } from "../../src/shell/arrays/bindings.js";
import { ArrayLedger, ArrayOwner } from "../../src/shell/arrays/ledger.js";
import { setup } from "./helpers.js";

for (const associative of [false, true]) {
  test(`repeated ${associative ? "associative" : "indexed"} clears retain only the latest cells`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const clear = IndexedBinding.prototype.softClearForReuse;
    let clears = 0;
    let largest = 0;
    let largestPayload = 0;
    context.mock.method(IndexedBinding.prototype, "softClearForReuse", function (this: IndexedBinding) {
      const fixture = [...this.values.values()].some(cell => cell.text?.value.startsWith("retired"));
      clear.call(this);
      if (!fixture) return;
      clears++;
      largest = Math.max(largest, this._stashValues?.size ?? 0, this._stashKeys?.size ?? 0, this._stashKeyByIndex?.size ?? 0);
      largestPayload = Math.max(largestPayload, this.owner.ledger.snapshot().used[2]!);
      assert.equal(this.values.size, 0);
      assert.equal(this.keys.size, 0);
      assert.equal(this.keyByIndex.size, 0);
      assert.equal(this.maximum, -1);
    });
    const result = await shell.exec(`${associative ? "declare -A a" : "a=()"}; for ((i=0;i<2000;i++)); do a[${associative ? "k$i" : "$i"}]=retired$i; a=(); done; say "\${#a[@]}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "0\n");
    assert.equal(clears, 2000);
    assert.equal(largest, 1, "discarded generations must not accumulate");
    assert.ok(largestPayload < 1024, `retained payload grew to ${largestPayload}`);
  });
}

test("dense refills reuse the previous generation's cells", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const clear = IndexedBinding.prototype.softClearForReuse;
  let previous: unknown[] | undefined;
  let clears = 0;
  context.mock.method(IndexedBinding.prototype, "softClearForReuse", function (this: IndexedBinding) {
    const cells = [...this.values.values()];
    if (cells.length === 4 && cells[0]?.text?.value.startsWith("dense")) {
      if (previous) for (let i = 0; i < cells.length; i++) assert.equal(cells[i], previous[i]);
      previous = cells;
      clears++;
    }
    clear.call(this);
  });
  const result = await shell.exec('a=(); for ((j=0;j<16;j++)); do for ((i=0;i<4;i++)); do a[$i]=dense$j; done; a=(); done; say "${#a[@]}"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "0\n");
  assert.equal(clears, 16);
});

test("retiring an older generation releases its slots while preserving shared text", async () => {
  const ledger = new ArrayLedger(4096, 128);
  const owner = ArrayOwner.create(ledger);
  const signal = new AbortController().signal;
  try {
    const binding = IndexedBinding.create(owner);
    const shared = await textToken(binding.owner, "shared", signal);
    binding.insert(0, shared);
    const oldSlot = binding.values.get(0)!.slot;
    const copy = await binding.copy(signal);
    binding.softClearForReuse();
    binding.insert(0, await textToken(binding.owner, "new", signal));
    binding.softClearForReuse();
    assert.equal(oldSlot.released, true);
    assert.equal(shared.references, 1);
    assert.equal(shared.admission.released, false);
    assert.equal(copy.get(0), "shared");
    assert.equal(binding.values.size, 0);
    assert.equal(binding._stashValues?.size, 1);
    assert.deepEqual(ledger.snapshot().used.slice(1, 3), [2, 9]);
    await binding.release();
    assert.equal(copy.get(0), "shared");
    assert.equal(ledger.snapshot().used[2], 6);
    await copy.release();
    assert.equal(shared.admission.released, true);
  } finally { await owner.close(); }
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});
