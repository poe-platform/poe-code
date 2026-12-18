import assert from "node:assert/strict";
import { test } from "node:test";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { ArrayFailure } from "../../src/shell/arrays/ledger.js";
import { StateMonitor } from "../../src/shell/arrays/state.js";
import { setup } from "./helpers.js";

for (const size of [128, 512]) test(`scalar array writes do not copy ${size} sibling cells`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const copy = IndexedBinding.prototype.copy;
  let copiedCells = 0;
  context.mock.method(IndexedBinding.prototype, "copy", async function (this: IndexedBinding, signal: AbortSignal) {
    if (this.get(size - 1) === String(size)) copiedCells += this.values.size;
    return copy.call(this, signal);
  });
  const result = await shell.exec(`a=({1..${size}}); for i in {1..8}; do a=$i; done; args "\${#a[@]}" "$a" "\${a[1]}" "\${a[-1]}"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [String(size), "8", "2", String(size)]);
  assert.equal(copiedCells, 0);
});

for (const [name, script, expected] of [
  ["append", 'a=(old tail); a+=new; args "${a[@]}"', ["oldnew", "tail"]],
  ["sparse", 'a=([9]=tail); a=new; args "${!a[@]}" "${a[@]}"', ["0", "9", "new", "tail"]],
  ["integer", 'declare -ai a=(2 7); a+=3*4; args "${a[@]}"', ["14", "7"]],
  ["uppercase", 'declare -au a=(old tail); a=new; args "${a[@]}"', ["NEW", "TAIL"]],
  ["readonly", 'a=(old tail); readonly a=new; args "${a[@]}"', ["new", "tail"]],
  ["local restoration", 'a=(outer tail); f() { local a=(inner local); a=new; args "${a[@]}"; }; f >/local; args "${a[@]}"', ["outer", "tail"]],
  ["subshell snapshot", 'a=(old tail); (a=new; args "${a[@]}") >/child; args "${a[@]}"', ["old", "tail"]],
  ["associative key zero", 'declare -A a=([key]=tail); a=new; a+=more; args "${a[0]}" "${a[key]}"', ["newmore", "tail"]],
] as const) test(`scalar array writes preserve ${name}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(script);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), expected);
});

test("scalar array writes preserve a snapshot retained during publication preparation", async context => {
  const { shell } = setup();
  let snapshot: IndexedBinding | undefined;
  let copiedCells = 0;
  const copy = IndexedBinding.prototype.copy;
  context.mock.method(IndexedBinding.prototype, "copy", async function (this: IndexedBinding, signal: AbortSignal) {
    if (this.get(1) === "tail") copiedCells += this.values.size;
    return copy.call(this, signal);
  });
  const prepare = StateMonitor.prototype.prepareTypedPublication;
  context.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function (this: StateMonitor, ...args: Parameters<typeof prepare>) {
    const result = await prepare.apply(this, args);
    if (args[0] === "a" && !snapshot && this.store?.get("a")?.get(1) === "tail") snapshot = this.store.get("a")!.retain();
    return result;
  });
  shell.register({ name: "inspect", execute() {
    assert.ok(snapshot);
    assert.equal(snapshot.get(0), "old");
    assert.equal(snapshot.get(1), "tail");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec('a=(old tail); a=new; a+=more; inspect; args "${a[@]}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["newmore", "tail"]);
    assert.equal(copiedCells, 2);
  } finally { await snapshot?.release(); await shell.dispose(); }
});

test("scalar array writes leave the original cells intact when publication preparation fails", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const prepare = StateMonitor.prototype.prepareTypedPublication;
  context.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function (this: StateMonitor, ...args: Parameters<typeof prepare>) {
    if (args[0] === "a" && this.store?.get("a")?.get(1) === "tail") throw new ArrayFailure("publication refused");
    return prepare.apply(this, args);
  });
  const result = await shell.exec('a=(old tail); a=new; args "${a[@]}"');
  assert.equal(result.exitCode, 0);
  assert.match(result.stderr, /publication refused/u);
  assert.deepEqual(JSON.parse(result.stdout), ["old", "tail"]);
});

for (const failure of ["stale", "allocation"] as const) test(`scalar array writes roll back on ${failure} failure`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  if (failure === "stale") {
    const prepare = StateMonitor.prototype.prepareTypedPublication;
    context.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function (this: StateMonitor, ...args: Parameters<typeof prepare>) {
      const result = await prepare.apply(this, args);
      const current = this.store?.get("a");
      if (args[0] === "a" && current?.get(1) === "tail") {
        const tickets = args[1].reserve({ generation: true, version: true, epoch: true });
        this.store!.revise("a", current, tickets);
      }
      return result;
    });
  } else {
    const insert = IndexedBinding.prototype.insert;
    context.mock.method(IndexedBinding.prototype, "insert", function (this: IndexedBinding, ...args: Parameters<typeof insert>) {
      if (args[1]?.value === "new") throw new ArrayFailure("allocation refused");
      return insert.apply(this, args);
    });
  }
  const result = await shell.exec('a=(old tail); a=new; args "${a[@]}"');
  assert.equal(result.exitCode, 0);
  assert.ok(result.stderr.includes(failure === "stale" ? "stale binding" : "allocation refused"), result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["old", "tail"]);
});
