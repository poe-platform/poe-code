import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 behavior: fallback assignments to associative
// members store the value under the literal * or @ key.
for (const key of ["*", "@"]) {
  for (const operator of [":=", "="]) {
    test(`associative member fallback assigns literal ${key} with ${operator}`, async t => {
      const { shell } = setup();
      t.after(() => shell.dispose());
      const session = shell.createSession();
      t.after(() => session.dispose());
      const result = await session.exec(`declare -A x; say "\${x[${key}]${operator}new}"; say "\${#x[@]} \${!x[@]}"`);
      assert.equal(result.stdout, `new\n1 ${key}\n`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      const state = await session.exec(`args "\${x["${key}"]}" "\${#x[@]}" "\${!x[@]}"`);
      assert.equal(state.stdout, JSON.stringify(["new", "1", key]));
      assert.equal(state.stderr, "");
      assert.equal(state.exitCode, 0);
    });
  }

  test(`associative member fallback preserves nonempty ${key} members`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`declare -A x=([kept]=value); args "\${x[${key}]:=\${side:=changed}}" "\${#x[@]}" "\${!x[@]}" "\${side-unset}"`);
    assert.equal(result.stdout, '["value","1","kept","unset"]');
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });

  test(`associative member fallback distinguishes null from unset for ${key}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`declare -A x=(["${key}"]=""); args "\${x[${key}]=unused}" "\${x["${key}"]}" "\${x[${key}]:=new}" "\${x["${key}"]}" "\${#x[@]}"`);
    assert.equal(result.stdout, '["","","new","new","1"]');
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
