import assert from "node:assert/strict";
import { test } from "node:test";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { setup } from "./helpers.js";

for (const size of [64, 128, 256]) {
  test(`populating ${size} integer elements uses linear slot writes`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    let copiedSlots = 0;
    let writes = 0;
    const copy = IndexedBinding.prototype.copy;
    context.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
      copiedSlots += this.values.size;
      return copy.apply(this, args);
    });
    const insert = IndexedBinding.prototype.insert;
    context.mock.method(IndexedBinding.prototype, "insert", function(this: IndexedBinding, ...args: Parameters<typeof insert>) {
      writes++;
      return insert.apply(this, args);
    });
    const result = await shell.exec(`declare -ai a; for ((i=0;i<${size};i++)); do a[$i]=$i; done; say "\${#a[@]} \${a[-1]}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${size} ${size - 1}\n`);
    assert.equal(copiedSlots, 0);
    assert.ok(writes <= size + 4, `slot writes grew beyond the elements plus shell bookkeeping: ${writes}`);
  });
}

for (const [name, source, stdout] of [
  ["previous values and arithmetic side effects", 'declare -ai a=(10 20); a[1]+="a[1]=7, a[0]+2"; say "${a[@]}"; a[2]="a[0]=99, a[1]+1"; say "${a[@]}"', "10 32\n99 32 33\n"],
  ["index side effects", 'declare -ai a=(10 20); i=1; a[i++]="a[0]+i"; a[(a[0]=7,3)]="a[0]+1"; say "$i ${a[@]}"', "2 7 12 8\n"],
  ["local inheritance", 'declare -ai a=(10 20); f(){ local -I a; a[1]+=3; a[2]=4; say "${a[@]}"; }; f; say "${a[@]}"', "10 23 4\n10 20\n"],
  ["subshell isolation", 'declare -ai a=(10 20); (a[1]+=3; a[2]=4; say "${a[@]}"); say "${a[@]}"', "10 23 4\n10 20\n"],
] as const) {
  test(`integer element publication preserves ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
}

for (const index of [1, 2]) {
  test(`failed integer conversion at ${index} preserves the target`, async context => {
    const { shell } = setup();
    const session = shell.createSession();
    context.after(async () => { await session.dispose(); await shell.dispose(); });
    assert.equal((await session.exec("declare -ai a=(10 20)")).exitCode, 0);
    const failed = await session.exec(`a[${index}]="a[0]=7, 1/0"`);
    assert.equal(failed.exitCode, 1);
    assert.ok(failed.stderr.includes("division by 0"), failed.stderr);
    const result = await session.exec('say "${#a[@]} ${a[@]}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "2 7 20\n");
  });
}

test("integer writes copy a retained binding before publication", async context => {
  const { shell } = setup();
  let saved: IndexedBinding | undefined;
  const insert = IndexedBinding.prototype.insert;
  context.mock.method(IndexedBinding.prototype, "insert", function(this: IndexedBinding, ...args: Parameters<typeof insert>) {
    insert.apply(this, args);
    if (!saved && args[0] === 1 && args[1]?.value === "20") saved = this.retain();
  });
  shell.register({ name: "inspect", execute() {
    assert.ok(saved);
    assert.equal(saved.values.size, 2);
    assert.equal(saved.get(0), "10");
    assert.equal(saved.get(1), "20");
    assert.equal(saved.maximum, 1);
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec('declare -ai a=(10 20); a[1]+=3; a[2]=4; inspect; say "${a[@]}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "10 23 4\n");
  } finally { await saved?.release(); await shell.dispose(); }
});
