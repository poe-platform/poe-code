import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.3 behavior without errexit: a keyed assignment cannot mix
// in unkeyed entries, even when its status is tested by an OR list.
for (const operator of ["=", "+="]) {
  for (const recovery of ["", " || say recovery"]) {
    test(`malformed associative ${operator} stops the shell${recovery}`, async context => {
      const { shell } = setup({ env: { LC_ALL: "C" } });
      context.after(() => shell.dispose());
      const result = await shell.exec(`declare -A m=([a]=old); m${operator}([a]=new b two)${recovery}; say "published \${m[a]} \${m[b]}"`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "shell: line 1: indexed array: associative compound entry requires a subscript\n");
    });
  }

  for (const entries of ["[a]=new [b]=two", "a new b two"]) {
    test(`valid associative ${operator}(${entries}) continues`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const result = await shell.exec(`declare -A m=([a]=old [keep]=retained); m${operator}(${entries}); say "published \${m[a]} \${m[b]} [\${m[keep]}]"`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, `published new two [${operator === "+=" ? "retained" : ""}]\n`);
      assert.equal(result.stderr, "");
    });
  }
}

test("malformed associative assignment exits its function and caller", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('declare -A m=([a]=old); f() { m=([a]=new b two); say inside; }; f || say recovery; say after');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("associative compound entry requires a subscript"));
});

test("malformed associative assignment only exits its subshell", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('declare -A m=([a]=old); (m+=([a]=new b two); say inside) || say "subshell $?"; say "parent ${m[a]}"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "subshell 1\nparent old\n");
  assert.ok(result.stderr.includes("associative compound entry requires a subscript"));
});
