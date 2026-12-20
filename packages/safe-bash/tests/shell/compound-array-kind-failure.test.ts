import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash behavior with LC_ALL=C; no errexit is enabled.
for (const [name, source, exitCode, stdout] of [
  ["indexed to associative", 'x=(old tail); declare -A x=([tag]=new) || say fallback; say "published $x"', 1, ""],
  ["associative to indexed", 'declare -A x=([tag]=old); declare -a x=(new) || say fallback; say "published ${x[tag]}"', 1, ""],
  ["typeset alias", 'x=(old tail); typeset -A x=([tag]=new) || say fallback; say later', 1, ""],
  ["scalar initializer", 'x=(old tail); declare -A x=new || say fallback; say "published $x"', 0, "fallback\npublished old\n"],
  ["quoted compound initializer", 'x=(old tail); declare -A "x=([tag]=new)" || say fallback; say "published $x"', 0, "fallback\npublished old\n"],
  ["function global declaration", 'x=(old tail); f(){ declare -gA x=([tag]=new) || say fallback; say inside; }; f; say after', 0, "fallback\ninside\nafter\n"],
  ["subshell containment", 'x=(old tail); (declare -A x=([tag]=new) || say fallback; say inside) || say outer; say after', 0, "outer\nafter\n"],
  ["declaration operands are not applied", 'x=(old tail); trap \'say "[$a][$x][$b]"\' EXIT; declare -A a=one x=([tag]=new) b=two || say fallback; say later', 1, "[][old][]\n"],
] as const) {
  test(`incompatible compound array: ${name}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stdout, stdout);
    assert.ok(result.stderr.includes("cannot convert"), result.stderr);
  });
}
