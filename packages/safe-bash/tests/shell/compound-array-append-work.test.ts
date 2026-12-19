import assert from "node:assert/strict";
import test from "node:test";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { ArrayFailure } from "../../src/shell/arrays/ledger.js";
import { StateMonitor } from "../../src/shell/arrays/state.js";
import { setup } from "./helpers.js";

for (const append of ['a+=("$@")', 'a+=({A,B})']) {
  test(`compound append stages only new slots: ${append}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const copy = IndexedBinding.prototype.copy;
    let copiedSlots = 0;
    t.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
      copiedSlots += this.values.size;
      return copy.apply(this, args);
    });
    for (const count of [16, 64]) {
      const result = await shell.exec(`set -- A B; a=(); for ((i=0;i<${count};i++)); do ${append}; done; say "\${#a[@]} \${a[0]} \${a[-1]}"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${count * 2} A B\n`);
      assert.equal(copiedSlots, 0, "appending must not traverse existing slots");
    }
  });
}

for (const [name, source, expected] of [
  ["empty fields and order", 'set -- "" A "" B ""; a=(old); a+=("$@"); args "${a[@]}"', '["old","","A","","B",""]'],
  ["no positional arguments", 'set --; a=(old); a+=("$@"); args "${a[@]}"', '["old"]'],
  ["self expansion", 'a=(A "" B); a+=("${a[@]}" "${a[@]}"); args "${a[@]}"', '["A","","B","A","","B","A","","B"]'],
  ["sparse suffix", 'set -- A B; a=([9]=old); a+=("$@"); args "${!a[@]}" "${a[@]}"', '["9","10","11","old","A","B"]'],
  ["expansion mutates target", 'set -- A B; a=(old); a+=("$@" "${a[5]:=side}"); args "${!a[@]}" "${a[@]}"', '["0","5","6","7","8","old","side","A","B","side"]'],
  ["explicit overwrite", 'set -- A B; a=(old); a+=("$@" [0]+=tail); args "${a[@]}"', '["oldtail","A","B"]'],
  ["scalar promotion", 'set -- A B; a=old; a+=("$@"); args "${a[@]}"', '["old","A","B"]'],
  ["case attributes", 'set -- a b; declare -au a=(old); a+=("$@"); args "${a[@]}"', '["OLD","A","B"]'],
] as const) test(`compound append preserves ${name}`, async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(source);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
});

test("compound append leaves the array unchanged when a later expansion fails", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('set -- A B; a=(old); trap \'args "${a[@]}"\' EXIT; a+=("$@" "${missing:?expansion failed}")');
  assert.equal(result.exitCode, 127, result.stderr);
  assert.ok(result.stderr.includes("expansion failed"), result.stderr);
  assert.equal(result.stdout, '["old"]');
});

test("compound appends copy a shared binding once and preserve its snapshot", async t => {
  const { shell } = setup();
  let snapshot: IndexedBinding | undefined;
  let copiedSlots = 0;
  const copy = IndexedBinding.prototype.copy;
  t.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
    copiedSlots += this.values.size;
    return copy.apply(this, args);
  });
  const prepare = StateMonitor.prototype.prepareTypedPublication;
  t.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function(this: StateMonitor, ...args: Parameters<typeof prepare>) {
    const result = await prepare.apply(this, args);
    const current = this.store?.get("a");
    if (args[0] === "a" && !snapshot && current?.get(0) === "old") snapshot = current.retain();
    return result;
  });
  shell.register({ name: "inspect", execute() {
    assert.ok(snapshot);
    assert.equal(snapshot.values.size, 1);
    assert.equal(snapshot.get(0), "old");
    assert.equal(snapshot.maximum, 0);
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec('set -- A B; a=(old); a+=("$@"); a+=("$@"); inspect; args "${a[@]}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["old","A","B","A","B"]');
    assert.equal(copiedSlots, 1);
  } finally { await snapshot?.release(); await shell.dispose(); }
});

test("compound append rolls back the whole suffix when slot allocation fails", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  let refused = false;
  const prepare = StateMonitor.prototype.prepareTypedPublication;
  t.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function(this: StateMonitor, ...args: Parameters<typeof prepare>) {
    const result = await prepare.apply(this, args);
    const current = this.store?.get("a");
    if (args[0] === "a" && current?.get(0) === "old") {
      let slots = 0;
      const reserve = current.owner.reserve;
      t.mock.method(current.owner, "reserve", function(this: IndexedBinding["owner"], ...requests: Parameters<typeof reserve>) {
        if (requests[0]?.slots === 1 && requests[0]?.metadata === 32 && ++slots === 2) {
          refused = true;
          throw new ArrayFailure("allocation refused");
        }
        return reserve.apply(this, requests);
      });
    }
    return result;
  });
  const result = await shell.exec('set -- A B; a=(old); a+=("$@"); args "${a[@]}"');
  assert.equal(refused, true);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.includes("allocation refused"), result.stderr);
  assert.equal(result.stdout, '["old"]');
});

test("compound append rejects a binding shared while staging its suffix", async t => {
  const { shell } = setup();
  let snapshot: IndexedBinding | undefined;
  const prepare = StateMonitor.prototype.prepareTypedPublication;
  t.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function(this: StateMonitor, ...args: Parameters<typeof prepare>) {
    const result = await prepare.apply(this, args);
    const current = this.store?.get("a");
    if (args[0] === "a" && current?.get(0) === "old") {
      const reserve = current.owner.reserve;
      t.mock.method(current.owner, "reserve", function(this: IndexedBinding["owner"], ...requests: Parameters<typeof reserve>) {
        if (!snapshot && requests[0]?.slots === 1 && requests[0]?.metadata === 32) snapshot = current.retain();
        return reserve.apply(this, requests);
      });
    }
    return result;
  });
  shell.register({ name: "inspect", execute() {
    assert.ok(snapshot);
    assert.equal(snapshot.values.size, 1);
    assert.equal(snapshot.get(0), "old");
    assert.equal(snapshot.maximum, 0);
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec('set -- A B; a=(old); a+=("$@"); inspect; args "${a[@]}"');
    assert.ok(snapshot);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stderr.includes("stale binding"), result.stderr);
    assert.equal(result.stdout, '["old"]');
  } finally { await snapshot?.release(); await shell.dispose(); }
});

test("compound append rolls back its suffix on index overflow", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('set -- A B; a=([9223372036854775806]=old); a+=("$@"); args "${!a[@]}" "${a[@]}"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.includes("index outside"), result.stderr);
  assert.equal(result.stdout, '["9223372036854775806","old"]');
});
