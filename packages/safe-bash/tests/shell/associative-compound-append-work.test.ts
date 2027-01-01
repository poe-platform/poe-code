import assert from "node:assert/strict";
import test from "node:test";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { ArrayFailure } from "../../src/shell/arrays/ledger.js";
import { StateMonitor } from "../../src/shell/arrays/state.js";
import { setup } from "./helpers.js";

for (const target of ["a", "ref"]) {
  for (const [key, added] of [['tail', true], ['"tail$i"', true], ['k0', false], ['"k$zero"', false]] as const) {
    test(`associative compound append stages only changed records: ${target}[${key}]`, async t => {
      const { shell } = setup();
      const session = shell.createSession();
      t.after(async () => { await session.dispose(); await shell.dispose(); });
      const copy = IndexedBinding.prototype.copy;
      let copiedKeys = 0;
      let copiedValues = 0;
      t.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
        copiedKeys += this.keys.size;
        copiedValues += this.values.size;
        return copy.apply(this, args);
      });
      for (const size of [8, 64]) {
        const initialized = await session.exec(`declare -A a=(${Array.from({ length: size }, (_, i) => `[k${i}]=v${i}`).join(" ")}); declare -n ref=a; zero=0`);
        assert.equal(initialized.exitCode, 0, initialized.stderr);
        copiedKeys = copiedValues = 0;
        const result = await session.exec(`for ((i=0;i<4;i++)); do ${target}+=([${key}]="$(say v$i)"); done; say "\${#a[@]}" "\${a[k0]}" "\${a[k${size - 1}]}" "\${a[${key === '"tail$i"' ? 'tail3' : 'tail'}]-missing}"`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, `${size + (added ? key === 'tail' ? 1 : 4 : 0)} ${added ? 'v0' : 'v3'} v${size - 1} ${added ? 'v3' : 'missing'}\n`);
        assert.deepEqual({ copiedKeys, copiedValues }, { copiedKeys: 0, copiedValues: 0 });
      }
    });
  }
}

test("associative compound appends isolate saved sessions and subshell forks", async t => {
  const { shell } = setup();
  const session = shell.createSession();
  t.after(async () => { await session.dispose(); await shell.dispose(); });
  assert.equal((await session.exec('declare -A a=([key]=old [sibling]=kept)')).exitCode, 0);
  const saved = session.state!;
  const savedJSON = JSON.stringify(saved);
  const independent = shell.createSession(saved);
  t.after(() => independent.dispose());
  assert.equal((await session.exec('key=key; tail=tail')).exitCode, 0);
  const read = 'say "${#a[@]} ${a[key]} ${a[sibling]} ${a[tail]-missing}"';
  const result = await session.exec(`(a+=(["$key"]=child ["$tail"]=child); ${read}); ${read}; a+=(["$key"]=parent ["$tail"]=parent); ${read}`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "3 child kept child\n2 old kept missing\n3 parent kept parent\n");
  assert.equal(JSON.stringify(saved), savedJSON);
  const restored = await independent.exec(read);
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.equal(restored.stdout, "2 old kept missing\n");
});

test("associative compound appends copy a shared table only on its first write", async t => {
  const { shell } = setup();
  let saved: IndexedBinding | undefined;
  let copies = 0;
  const copy = IndexedBinding.prototype.copy;
  t.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
    copies++;
    return copy.apply(this, args);
  });
  const prepare = StateMonitor.prototype.prepareTypedPublication;
  t.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function(this: StateMonitor, ...args: Parameters<typeof prepare>) {
    const result = await prepare.apply(this, args);
    const current = this.store?.get("a");
    if (args[0] === "a" && !saved && current?.get(0) === "old") saved = current.retain();
    return result;
  });
  shell.register({ name: "inspect", execute() {
    assert.ok(saved);
    assert.equal(saved.values.size, 2);
    assert.equal(saved.keys.size, 2);
    assert.equal(saved.get(0), "old");
    assert.equal(saved.get(1), "kept");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec('declare -A a=([key]=old [sibling]=kept); key=key; a+=(["$key"]=new); a+=(["$key"]+=tail); inspect; say "${a[key]} ${a[sibling]}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "newtail kept\n");
    assert.equal(copies, 1);
  } finally { await saved?.release(); await shell.dispose(); }
});

for (const assignment of ['a+=([tail]="${missing:?failed value}")', 'a+=(["${missing:?failed key}"]=value)']) {
  test(`failed associative compound expansion preserves the table: ${assignment}`, async t => {
    const { shell } = setup();
    const session = shell.createSession();
    t.after(async () => { await session.dispose(); await shell.dispose(); });
    assert.equal((await session.exec('declare -A a=([key]=old [sibling]=kept)')).exitCode, 0);
    const failed = await session.exec(assignment);
    assert.equal(failed.exitCode, 127, failed.stderr);
    assert.match(failed.stderr, /failed (value|key)/u);
    const result = await session.exec('say "${#a[@]} ${a[key]} ${a[sibling]} ${a[tail]-missing}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "2 old kept missing\n");
  });
}

test("associative compound append releases a staged key when slot allocation fails", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  let refused = false;
  let ledger: IndexedBinding["owner"]["ledger"] | undefined;
  const prepare = StateMonitor.prototype.prepareTypedPublication;
  t.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function(this: StateMonitor, ...args: Parameters<typeof prepare>) {
    const result = await prepare.apply(this, args);
    const current = this.store?.get("a");
    if (args[0] === "a" && current?.get(0) === "old") {
      ledger = current.owner.ledger;
      const reserve = current.owner.reserve;
      t.mock.method(current.owner, "reserve", function(this: IndexedBinding["owner"], ...requests: Parameters<typeof reserve>) {
        if (!refused && requests[0]?.slots === 1 && requests[0]?.metadata === 32) {
          refused = true;
          throw new ArrayFailure("allocation refused");
        }
        return reserve.apply(this, requests);
      });
    }
    return result;
  });
  const result = await shell.exec('declare -A a=([key]=old); key=tail; a+=(["$key"]=value); say "${#a[@]} ${!a[@]} ${a[key]}"');
  assert.equal(refused, true);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stderr, /allocation refused/u);
  assert.equal(result.stdout, "1 key old\n");
  await shell.dispose();
  assert.ok(ledger);
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});
