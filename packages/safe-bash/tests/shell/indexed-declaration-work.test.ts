import assert from "node:assert/strict";
import test from "node:test";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { setup } from "./helpers.js";

for (const size of [16, 64]) {
  test(`indexed declarations populate ${size} cells without copying existing cells`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    let copiedCells = 0;
    let writes = 0;
    const copy = IndexedBinding.prototype.copy;
    t.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
      copiedCells += this.values.size;
      return copy.apply(this, args);
    });
    const insert = IndexedBinding.prototype.insert;
    t.mock.method(IndexedBinding.prototype, "insert", function(this: IndexedBinding, ...args: Parameters<typeof insert>) {
      writes++;
      return insert.apply(this, args);
    });
    const result = await shell.exec(`a=(); for ((i=0;i<${size};i++)); do declare -a a[i]=$i; done; say "\${#a[@]} \${a[0]} \${a[-1]}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${size} 0 ${size - 1}\n`);
    assert.equal(copiedCells, 0, "growing an exclusively owned array must not traverse existing cells");
    assert.ok(writes <= size + 4, `expected one write per element plus shell bookkeeping, got ${writes}`);
  });
}

for (const [name, source, expected] of [
  ["replacement, append and negative indices", 'a=(old keep); declare -a a[0]+=tail; declare -a a[-1]=last; declare -a a[5]=sparse; say "${!a[@]}:${a[*]}"', "0 1 5:oldtail last sparse\n"],
  ["local shadowing", 'a=(outer keep); f(){ local -a a[1]=inner; declare -a a[2]=tail; say "${!a[@]}:${a[*]}"; }; f; say "${a[*]}"', "1 2:inner tail\nouter keep\n"],
  ["inherited locals", 'a=(outer keep); f(){ local -aI a[1]=inner; declare -a a[2]=tail; say "${a[*]}"; }; f; say "${a[*]}"', "outer inner tail\nouter keep\n"],
  ["subshell isolation", 'a=(outer keep); (declare -a a[1]=inner; say "${a[*]}"); say "${a[*]}"', "outer inner\nouter keep\n"],
] as const) {
  test(`indexed declaration preserves ${name}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

for (const operand of ["-a a[1/0]=bad", "-a a[-3]=bad", "-ai a[1]=1/0"]) {
  test(`failed indexed declaration preserves existing cells: ${operand}`, async t => {
    const { shell } = setup();
    const session = shell.createSession();
    t.after(async () => { await session.dispose(); await shell.dispose(); });
    assert.equal((await session.exec("a=(old keep)")).exitCode, 0);
    const failed = await session.exec(`declare ${operand}`);
    assert.notEqual(failed.exitCode, 0);
    assert.notEqual(failed.stderr, "");
    const result = await session.exec('say "${#a[@]} ${a[*]}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "2 old keep\n");
  });
}

for (const retainDuringIndex of [false, true]) {
  test(`indexed declarations preserve snapshots retained ${retainDuringIndex ? "during" : "before"} subscript evaluation`, async t => {
    const { shell } = setup();
    let snapshot: IndexedBinding | undefined;
    let retainOriginal: (() => IndexedBinding) | undefined;
    let copiedCells = 0;
    const copy = IndexedBinding.prototype.copy;
    t.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
      copiedCells += this.values.size;
      return copy.apply(this, args);
    });
    const insert = IndexedBinding.prototype.insert;
    t.mock.method(IndexedBinding.prototype, "insert", function(this: IndexedBinding, ...args: Parameters<typeof insert>) {
      insert.apply(this, args);
      if (!retainOriginal && args[0] === 1 && args[1]?.value === "keep") {
        retainOriginal = () => this.retain();
        if (!retainDuringIndex) snapshot = this.retain();
      }
    });
    shell.register({ name: "retain", execute() {
      assert.ok(retainOriginal);
      snapshot = retainOriginal();
      return { exitCode: 0 };
    } });
    shell.register({ name: "inspect", execute() {
      assert.ok(snapshot);
      assert.equal(snapshot.values.size, 2);
      assert.equal(snapshot.get(0), "old");
      assert.equal(snapshot.get(1), "keep");
      assert.equal(snapshot.maximum, 1);
      return { exitCode: 0 };
    } });
    try {
      const index = retainDuringIndex ? "$(retain; say 1)" : "1";
      const result = await shell.exec(`a=(old keep); declare -a 'a[${index}]=new'; declare -a a[2]=tail; inspect; say "\${a[*]}"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "old new tail\n");
      assert.equal(copiedCells, 2);
    } finally { await snapshot?.release(); await shell.dispose(); }
  });
}
