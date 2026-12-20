import assert from "node:assert/strict";
import { test } from "node:test";
import { BindingStore } from "../../src/shell/arrays/bindings.js";
import { ArrayFailure } from "../../src/shell/arrays/ledger.js";
import { setup } from "./helpers.js";

for (const [name, initialize, declaration, diagnostic] of [
  ["indexed to associative", "x=(old tail)", "declare -A a=one x b=two", "declare: x: indexed array: cannot convert array kind"],
  ["associative to indexed", "declare -A x=([0]=old [tail]=keep)", "declare -a a=one x b=two", "declare: x: indexed array: cannot convert array kind"],
  ["readonly scalar promotion", "readonly x=old", "declare -A a=one x b=two", "declare: x: indexed array: readonly binding"],
  ["readonly scalar assignment", "readonly x=old", "declare -A a=one x=new b=two", "x: readonly variable"],
  ["invalid identifier control", "x=(old tail)", "declare -A a=one 1bad b=two", "declare: `1bad': not a valid identifier"],
  ["typeset alias", "x=(old tail)", "typeset -A a=one x b=two", "typeset: x: indexed array: cannot convert array kind"],
] as const) {
  test(`declaration processes later operands after ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`${initialize}; ${declaration} || say "recovery $? [$a][$x][$b]"; say "$x" "\${#x[@]}"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `recovery 1 [one][old][two]\nold ${name.startsWith("readonly") ? 1 : 2}\n`);
    assert.equal(result.stderr, `shell: line 1: ${diagnostic}\n`);
  });
}

test("local declaration continues after a conflict and restores the caller", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('x=outer; f() { local -a x=(old tail); local -A a=one x b=two || say "recovery $? [$a][$x][$b]"; }; f; say "$x"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "recovery 1 [one][old][two]\nouter\n");
  assert.equal(result.stderr, "shell: line 1: local: x: indexed array: cannot convert array kind\n");
});

test("fatal declaration arithmetic does not process later operands or recovery", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('trap \'say "[$a][$x][$b]"\' EXIT; declare -ai a=1 x=1/0 b=2 || say recovery; say later');
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "[1][][]\n");
  assert.ok(result.stderr.includes("division by 0"), result.stderr);
});

test("array resource failures stop the declaration operand loop", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const prepare = BindingStore.prototype.prepareName;
  let refused = false;
  context.mock.method(BindingStore.prototype, "prepareName", function(this: BindingStore, ...args: Parameters<typeof prepare>) {
    if (args[0] === "x") {
      refused = true;
      throw new ArrayFailure("private payload limit exceeded");
    }
    return prepare.apply(this, args);
  });
  const result = await shell.exec('declare -A a=one x b=two || say "recovery $? [$a][$x][$b]"');
  assert.equal(refused, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "recovery 1 [one][][]\n");
  assert.equal(result.stderr, "shell: line 1: indexed array: private payload limit exceeded\n");
});
