import assert from "node:assert/strict";
import { test } from "node:test";
import { BindingStore, IndexedBinding, textToken } from "../../src/shell/arrays/bindings.js";
import { ArrayLedger, ArrayOwner } from "../../src/shell/arrays/ledger.js";
import { setup } from "./helpers.js";

test("pipeline stages do not register untouched array bindings", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const session = shell.createSession();
  context.after(() => session.dispose());
  const setupResult = await session.exec(Array.from({ length: 64 }, (_, index) => `bucket${index}=(value)`).join("; "));
  assert.equal(setupResult.exitCode, 0, setupResult.stderr);
  let tracking = false;
  shell.register({ name: "start", execute() { tracking = true; return { exitCode: 0 }; } });
  shell.register({ name: "stop", execute() { tracking = false; return { exitCode: 0 }; } });
  let registrations = 0;
  const retain = IndexedBinding.prototype.retain;
  let retained = 0;
  context.mock.method(IndexedBinding.prototype, "retain", function(this: IndexedBinding) {
    if (tracking && this.get(0) === "value") retained++;
    return retain.call(this);
  });
  for (const method of ["prepareExistingName", "publish"] as const) {
    const original = BindingStore.prototype[method];
    context.mock.method(BindingStore.prototype, method, function(this: BindingStore, ...args: Parameters<typeof original>) {
      if (tracking && args[0].startsWith("bucket")) registrations++;
      return Reflect.apply(original, this, args);
    });
  }
  const result = await session.exec('start; for i in {1..8}; do : | :; done; stop; say "$i ${bucket0[0]} ${bucket63[0]}"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "8 value value\n");
  assert.equal(registrations, 0, "unused arrays need no child name preparations or publications");
  assert.equal(retained, 0, "unused arrays need no per-binding retains");
});

test("pipeline array snapshots preserve inherited values and isolate nested writes", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    bucket=(parent tail)
    declare -A assoc=([key]=parent)
    mutate() {
      say "\${bucket[*]}:\${assoc[key]}"
      bucket[0]=child
      assoc[key]=child
      { bucket[1]=nested; unset 'assoc[key]'; say "\${bucket[*]}:\${assoc[key]-unset}"; } | pass
      say "\${bucket[*]}:\${assoc[key]}"
      unset bucket
      bucket=(fresh)
      say "\${bucket[*]}"
    }
    mutate | pass
    say "\${bucket[*]}:\${assoc[key]}"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "parent tail:parent\nchild nested:unset\nchild tail:child\nfresh\nparent tail:parent\n");
});

async function publish(store: BindingStore, name: string, value: string) {
  const signal = new AbortController().signal;
  const binding = IndexedBinding.create(store.owner);
  binding.insert(0, await textToken(binding.owner, value, signal));
  const prepared = await store.prepareName(name, store.owner, signal);
  const tickets = store.tickets(name);
  try { await store.publish(name, binding, tickets, prepared); }
  finally { tickets.release(); }
  return binding;
}

test("shared binding tables keep snapshot order and preserve parent changes", async () => {
  const ledger = new ArrayLedger(4096, 256);
  const owner = ArrayOwner.create(ledger);
  const parent = BindingStore.create(owner);
  const child = BindingStore.create(owner);
  const grandchild = BindingStore.create(owner);
  try {
    const first = await publish(parent, "first", "parent");
    await publish(parent, "second", "second");
    child.bindings.inherit(parent.bindings);
    grandchild.bindings.inherit(child.bindings);
    assert.equal(first.references, 1);
    await publish(parent, "first", "replacement");
    await parent.remove("second", { generation: 0, version: 0, epoch: 0 });
    await publish(parent, "third", "new");
    assert.deepEqual([...child.bindings.keys()], ["first", "second"]);
    assert.deepEqual([...parent.bindings.keys()], ["first", "third"]);
    assert.equal(child.get("first")!.get(0), "parent");
    assert.equal(child.get("second")!.get(0), "second");
    await child.remove("first", { generation: 0, version: 0, epoch: 0 });
    await publish(child, "first", "child");
    assert.deepEqual([...child.bindings.keys()], ["second", "first"]);
    assert.deepEqual([...grandchild.bindings.keys()], ["first", "second"]);
    assert.equal(grandchild.get("first")!.get(0), "parent");
    assert.equal(parent.get("first")!.get(0), "replacement");
  } finally {
    parent.bindings.close();
    child.bindings.close();
    grandchild.bindings.close();
    await owner.close();
  }
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});

test("closing a source keeps untouched arrays alive until its last snapshot closes", async () => {
  const ledger = new ArrayLedger(4096, 256);
  const owner = ArrayOwner.create(ledger);
  const parent = BindingStore.create(owner);
  const child = BindingStore.create(owner);
  const grandchild = BindingStore.create(owner);
  const binding = await publish(parent, "bucket", "retained");
  child.bindings.inherit(parent.bindings);
  grandchild.bindings.inherit(child.bindings);
  parent.bindings.close();
  child.bindings.close();
  assert.equal(binding.references, 1, "closing untouched sources does not materialize entries");
  assert.equal(grandchild.get("bucket")!.get(0), "retained");
  grandchild.bindings.close();
  assert.equal(binding.references, 0);
  await owner.close();
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});

test("cancelling nested pipeline snapshots releases array resources", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const ledgers = new Set<ArrayLedger>();
  const create = ArrayOwner.create;
  context.mock.method(ArrayOwner, "create", (...args: Parameters<typeof create>) => {
    ledgers.add(args[0]);
    return create(...args);
  });
  const controller = new AbortController();
  const reason = new Error("cancel array stages");
  shell.register({ name: "cancel", execute() { controller.abort(reason); return { exitCode: 0 }; } });
  await assert.rejects(shell.exec('bucket=(parent); { bucket[0]=child; { bucket[1]=nested; cancel; } | pass; } | pass', {
    signal: controller.signal,
  }), error => error === reason);
  await shell.dispose();
  assert.ok(ledgers.size > 0);
  for (const ledger of ledgers) assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});

test("failed lazy binding admission preserves values and releases partial reservations", async () => {
  const ledger = new ArrayLedger(4096, 256);
  const owner = ArrayOwner.create(ledger);
  const parent = BindingStore.create(owner);
  const child = BindingStore.create(owner);
  const binding = await publish(parent, "bucket", "parent");
  child.bindings.inherit(parent.bindings);
  const before = ledger.snapshot();
  const occupied = owner.reserve({ slots: before.caps![1]! - before.used[1]! });
  const full = ledger.snapshot().used.slice(0, 4);
  assert.throws(() => child.get("bucket"), /Map slot limit exceeded/u);
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), full);
  assert.equal(binding.references, 1);
  occupied.release();
  assert.equal(child.get("bucket")!.get(0), "parent");
  assert.equal(parent.get("bucket")!.get(0), "parent");
  child.bindings.close();
  parent.bindings.close();
  await owner.close();
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});
