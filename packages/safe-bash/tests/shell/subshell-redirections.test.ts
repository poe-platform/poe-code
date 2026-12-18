import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash behavior: redirects on (...) belong to the child shell.
for (const [source, stdout] of [
  ['exec {fd}>parent; saved=$fd; (say inside >&$fd) {fd}>child; say outside >&$fd; say "parent=$(<parent) child=$(<child)"; say "$saved $fd"', "parent=outside child=inside\n10 10\n"],
  ['(say inside >&$fd) {fd}>child; say "${fd-unset} $(<child)"', "unset inside\n"],
  ['i=0; (say "$i") >"test$((i++))"; say "$i $(<test0)"', "0 1\n"],
  ['(say "$BASH_SUBSHELL") >"level$BASH_SUBSHELL"; say "$(<level1) $BASH_SUBSHELL"', "1 0\n"],
  ['exec 3>parent; (say inside >&3) 3>child; say outside >&3; say "parent=$(<parent) child=$(<child)"', "parent=outside child=inside\n"],
] as const) {
  test(`subshell redirects preserve parent state: ${source}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, stdout);
  });
}

test("failed subshell redirects preserve parent variables and descriptors", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('exec {fd}>parent; i=0; (say never) {fd}>"child$((i++))" <missing; say "status=$? i=$i fd=$fd"; say outside >&$fd; say "parent=$(<parent) child=$(<child0)"');
  assert.equal(result.exitCode, 0);
  assert.match(result.stderr, /missing/);
  assert.equal(result.stdout, "status=1 i=0 fd=10\nparent=outside child=\n");
});
