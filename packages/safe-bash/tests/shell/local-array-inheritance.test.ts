import assert from "node:assert/strict";
import { test } from "node:test";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { setup } from "./helpers.js";

for (const [initial, declaration, key] of [
  ["a=({1..64})", "local -I a", "0"],
  ["a=({1..64})", "local -aI a", "0"],
  ["declare -A a=([first]=1 [second]=2)", "local -I a", "first"],
  ["declare -A a=([first]=1 [second]=2)", "local -AI a", "first"],
  ["a=({1..64}); shopt -s localvar_inherit", "local a", "0"],
] as const) {
  test(`${declaration} retains read-only inherited arrays: ${initial}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const copy = t.mock.method(IndexedBinding.prototype, "copy");
    const result = await shell.exec(`${initial}; f() { ${declaration}; x=\${a[${key}]}; }; for i in 1 2 3; do f; done; say "$x"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "1\n");
    assert.equal(copy.mock.callCount(), 0);
  });
}

for (const [operation, inner] of [
  ["a[0]=9", "9 2 3"],
  ["a+=(4)", "1 2 3 4"],
  ["((a[0]+=1))", "2 2 3"],
  ["unset 'a[1]'", "1 3"],
  ["unset a", ""],
] as const) {
  test(`inherited local isolates ${operation} and restores nested scopes`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`a=(1 2 3); g() { local -aI a; ${operation}; say "\${a[*]}"; }; f() { local -I a; g; say "\${a[*]}"; a[0]=8; }; f; say "\${a[*]}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${inner}\n1 2 3\n1 2 3\n`);
  });
}

test("inherited associative locals preserve key order across writes and nested restoration", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`
    declare -A a=([first]=1 [second]=2 [third]=3)
    before=\${!a[*]}
    g() { local -AI a; unset 'a[second]'; a[fourth]=4; say "\${a[second]-unset} \${a[fourth]}"; }
    f() { local -I a; g; say "\${!a[*]}"; say "\${a[first]} \${a[second]} \${a[third]}"; }
    f
    say "$before"
    say "\${!a[*]}"
    say "\${a[first]} \${a[second]} \${a[third]} \${a[fourth]-unset}"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const [inner, restoredKeys, restoredValues, originalKeys, outerKeys, outerValues] = result.stdout.trim().split("\n");
  assert.equal(inner, "unset 4");
  assert.equal(restoredKeys, originalKeys);
  assert.equal(outerKeys, originalKeys);
  assert.equal(restoredValues, "1 2 3");
  assert.equal(outerValues, "1 2 3 unset");
});
