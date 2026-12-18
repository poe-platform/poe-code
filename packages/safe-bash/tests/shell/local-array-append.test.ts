import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior with LC_ALL=C.
for (const [name, source, stdout] of [
  ["new local array", 'x=(old keep); f(){ local x+=(new tail); echo "${x[@]}"; }; f; echo "${x[@]}"', "new tail\nold keep\n"],
  ["new local scalar", 'x=old; f(){ local x+=new; echo "$x"; }; f; echo "$x"', "new\nold\n"],
  ["scalar promoted to a local array", 'x=old; f(){ local x+=(new tail); echo "${x[@]}"; }; f; echo "$x"', "new tail\nold\n"],
  ["existing local array", 'x=(old keep); f(){ local x=(first); local x+=(new tail); echo "${x[@]}"; }; f; echo "${x[@]}"', "first new tail\nold keep\n"],
  ["existing local scalar", 'x=old; f(){ local x=first; local x+=new; echo "$x"; }; f; echo "$x"', "firstnew\nold\n"],
  ["nested local array", 'x=(global); g(){ local x+=(new); echo "${x[@]}"; }; f(){ local x=(old keep); g; echo "${x[@]}"; }; f; echo "${x[@]}"', "new\nold keep\nglobal\n"],
  ["empty local append", 'x=(old keep); f(){ local x+=(); echo "${#x[@]}"; }; f; echo "${x[@]}"', "0\nold keep\n"],
  ["expansion reads the caller array", 'x=(old keep); f(){ local x+=("${x[@]}" new); echo "${x[@]}"; }; f; echo "${x[@]}"', "old keep new\nold keep\n"],
  ["quoted compound append", "x=(old keep); f(){ local -a x+='(new tail)'; echo \"${x[@]}\"; }; f; echo \"${x[@]}\"", "new tail\nold keep\n"],
  ["explicit inheritance", 'x=(old keep); f(){ local -I x+=(new tail); echo "${x[@]}"; }; f; echo "${x[@]}"', "old keep new tail\nold keep\n"],
  ["localvar_inherit", 'shopt -s localvar_inherit; x=(old keep); f(){ local x+=(new tail); echo "${x[@]}"; }; f; echo "${x[@]}"', "old keep new tail\nold keep\n"],
  ["declare alias", 'x=(old keep); f(){ declare x+=(new tail); echo "${x[@]}"; }; f; echo "${x[@]}"', "new tail\nold keep\n"],
  ["typeset alias", 'x=(old keep); f(){ typeset x+=(new tail); echo "${x[@]}"; }; f; echo "${x[@]}"', "new tail\nold keep\n"],
] as const) {
  test(`local append: ${name}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
}
