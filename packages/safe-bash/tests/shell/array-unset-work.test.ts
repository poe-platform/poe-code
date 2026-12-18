import assert from "node:assert/strict";
import { test } from "node:test";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { setup } from "./helpers.js";

for (const selector of ["i", "9999"]) {
  test(`unsetting ${selector} avoids copying and scanning unrelated elements`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    let iterations = 0;
    let slots = 0;
    let scans = 0;
    const iterator = Map.prototype[Symbol.iterator];
    const keys = Map.prototype.keys;
    Map.prototype[Symbol.iterator] = function(this: Map<unknown, { text?: { shellValue: unknown } }>) {
      if (this.get(127)?.text?.shellValue === "128") { iterations++; slots += this.size; }
      return iterator.call(this);
    };
    Map.prototype.keys = function(this: Map<unknown, { text?: { shellValue: unknown } }>) {
      if (this.get(127)?.text?.shellValue === "128") scans++;
      return keys.call(this);
    };
    try {
      const result = await shell.exec(`a=({1..128}); for i in {1..16}; do unset 'a[${selector}]'; done; say "\${#a[@]} \${a[0]} \${a[-1]}"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${selector === "i" ? 112 : 128} 1 128\n`);
      assert.deepEqual({ iterations, slots, scans }, { iterations: 0, slots: 0, scans: 0 });
    } finally { Map.prototype[Symbol.iterator] = iterator; Map.prototype.keys = keys; }
  });
}

for (const [name, source, stdout] of [
  ["sparse maxima and negative indices", 'a=([2]=low [9007199254740993]=middle [9223372036854775807]=last); unset "a[-1]"; say "${a[-1]}"; unset "a[-1]"; say "${a[-1]} ${!a[*]}"; unset "a[-1]"; a+=(new); say "${!a[*]} ${a[*]}"', "middle\nlow 2\n0 new\n"],
  ["subscript side effects for absent and present elements", 'a=(first second last); i=8; unset \'a[i++]\'; say "$i ${#a[@]}"; i=1; unset \'a[i++]\'; say "$i ${!a[*]} ${a[-1]}"; unset \'a[(a[7]=42,7)]\'; say "${!a[*]} ${a[-1]}"', "9 3\n2 0 2 last\n0 2 last\n"],
  ["saved function prefix", 'a=(first second last); f() { a=(inner middle tail); unset "a[1]"; say "${a[*]}"; }; a=temp f; say "${a[*]}"', "inner tail\nfirst second last\n"],
  ["saved local binding", 'a=(first second last); f() { local -I a; unset "a[-1]"; say "${a[-1]}"; }; f; say "${a[*]}"', "second\nfirst second last\n"],
  ["subshell binding", 'a=(first second last); (unset "a[1]"; say "${a[*]}"); say "${a[*]}"', "first last\nfirst second last\n"],
  ["associative deletion and insertion", 'declare -A a=([first]=one [last]=two); unset "a[last]"; a[next]=three; say "${#a[@]} ${a[first]} ${a[next]} ${a[last]-absent}"', "2 one three absent\n"],
] as const) {
  test(`array unset preserves ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
}

for (const index of [1, 2, 9999]) {
  test(`unset at ${index} preserves a retained binding`, async context => {
    const { shell } = setup();
    let saved: IndexedBinding | undefined;
    const insert = IndexedBinding.prototype.insert;
    context.mock.method(IndexedBinding.prototype, "insert", function(this: IndexedBinding, ...args: Parameters<typeof insert>) {
      insert.apply(this, args);
      if (!saved && args[1]?.value === "last") saved = this.retain();
    });
    shell.register({ name: "inspect", execute() {
      assert.ok(saved);
      assert.equal(saved.values.size, 3);
      assert.equal(saved.get(1), "second");
      assert.equal(saved.get(2), "last");
      assert.equal(saved.maximum, 2);
      return { exitCode: 0 };
    } });
    try {
      const result = await shell.exec(`a=(first second last); unset 'a[${index}]'; inspect; say "\${#a[@]} \${a[-1]}"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, index === 9999 ? "3 last\n" : index === 2 ? "2 second\n" : "2 last\n");
    } finally { await saved?.release(); await shell.dispose(); }
  });
}
