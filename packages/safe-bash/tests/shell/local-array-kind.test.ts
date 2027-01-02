import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior with LC_ALL=C.
for (const [name, source, stdout] of [
  ["inferred indexed local over associative caller", 'declare -A x=([key]=old); f(){ local x=(new tail); echo "$? ${#x[@]} ${x[0]} ${x[1]}"; }; f; echo "${x[key]}"', "0 2 new tail\nold\n"],
  ["explicit indexed local over associative caller", 'declare -A x=([key]=old); f(){ local -a x=(new tail); echo "$? ${#x[@]} ${x[0]} ${x[1]}"; }; f; echo "${x[key]}"', "0 2 new tail\nold\n"],
  ["associative local over indexed caller", 'x=(old keep); f(){ local -A x=([key]=new [other]=tail); echo "$? ${#x[@]} ${x[key]} ${x[other]}"; }; f; echo "${x[0]} ${x[1]}"', "0 2 new tail\nold keep\n"],
  ["initializer reads the associative caller", 'declare -A x=([key]=old); f(){ local x=("${x[key]}" tail); echo "$? ${#x[@]} ${x[0]} ${x[1]}"; }; f; echo "${x[key]}"', "0 2 old tail\nold\n"],
  ["associative pair initializer reads the indexed caller", 'x=(old keep); f(){ local -A x=(key "${x[0]}" other tail); echo "$? ${#x[@]} ${x[key]} ${x[other]}"; }; f; echo "${x[0]} ${x[1]}"', "0 2 old tail\nold keep\n"],
  ["arithmetic subscripts use the new indexed local", 'declare -A x=([key]=old); f(){ local -a x=([1+1]=new tail); echo "$? ${#x[@]} ${x[2]} ${x[3]}"; }; f; echo "${x[key]}"', "0 2 new tail\nold\n"],
  ["integer values use the new indexed local", 'declare -A x=([key]=old); f(){ local -ai x=(2+3 4+5); echo "$? ${#x[@]} ${x[0]} ${x[1]}"; }; f; echo "${x[key]}"', "0 2 5 9\nold\n"],
  ["explicit inheritance preserves associative kind", 'declare -A x=([key]=old); f(){ local -I x=(key new other tail); echo "$? ${#x[@]} ${x[key]} ${x[other]}"; }; f; echo "${x[key]}"', "0 2 new tail\nold\n"],
  ["localvar_inherit preserves associative kind", 'shopt -s localvar_inherit; declare -A x=([key]=old); f(){ local x=(key new other tail); echo "$? ${#x[@]} ${x[key]} ${x[other]}"; }; f; echo "${x[key]}"', "0 2 new tail\nold\n"],
  ["nested locals restore each kind", 'x=(old keep); g(){ local -a x=(nested tail); echo "${x[0]} ${x[1]}"; }; f(){ local -A x=([key]=new); g; echo "${x[key]}"; }; f; echo "${x[0]} ${x[1]}"', "nested tail\nnew\nold keep\n"],
  ["declare alias", 'declare -A x=([key]=old); f(){ declare x=(new tail); echo "${x[0]} ${x[1]}"; }; f; echo "${x[key]}"', "new tail\nold\n"],
  ["inferred typeset alias", 'declare -A x=([key]=old); f(){ typeset x=(new tail); echo "${x[0]} ${x[1]}"; }; f; echo "${x[key]}"', "new tail\nold\n"],
  ["global associative declaration", 'declare -A x=([key]=old); f(){ declare -gA x=(key new other tail); }; f; echo "${x[key]} ${x[other]}"', "new tail\n"],
  ["function prefix preserves local kind selection", 'declare -A x=([key]=old); f(){ local x=(new tail); echo "${x[0]} ${x[1]}"; }; x=prefix f; echo "${x[key]}"', "new tail\nold\n"],
  ["existing associative local retains pair interpretation", 'f(){ local -A x=([key]=old); local x=(key new other tail); echo "${x[key]} ${x[other]}"; }; f', "new tail\n"],
  ["typeset alias", 'x=(old keep); f(){ typeset -A x=([key]=new); echo "${x[key]}"; }; f; echo "${x[0]} ${x[1]}"', "new\nold keep\n"],
] as const) {
  test(`local array kind: ${name}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
}

for (const [name, source, stdout] of [
  ["existing local", 'x=(old keep); f(){ local -A x=([key]=new); local -a x=(bad); echo "$? ${x[key]}"; }; f; echo "${x[0]} ${x[1]}"', "1 new\nold keep\n"],
  ["inherited local", 'declare -A x=([key]=old); f(){ local -Ia x=(bad); echo "$? ${x[key]}"; }; f; echo "${x[key]}"', "1 old\nold\n"],
] as const) {
  test(`local array kind rejects conversion of ${name}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.ok(result.stderr.includes("cannot convert array kind"), result.stderr);
    assert.equal(result.stdout, stdout);
  });
}
