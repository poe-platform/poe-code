import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior with LC_ALL=C.
for (const [label, source, stdout] of [
  ["indexed array", 'x=(old keep); declare -n x=new; echo "$? ${x[@]}"; x=wrong; echo "$new"', "1 old keep\n\n"],
  ["global declaration in a function", 'x=(old keep); f(){ declare -gn x=new; echo "$? ${x[@]}"; }; f; x=wrong; echo "$new"', "1 old keep\n\n"],
  ["global hidden by a local", 'x=(old keep); f(){ local x=local; declare -gn x=new; echo "$? $x"; }; f; echo "${x[@]}"', "1 local\nold keep\n"],
  ["existing local array", 'f(){ local x=(old keep); local -n x=new; echo "$? ${x[@]}"; }; f', "1 old keep\n"],
  ["inherited local array", 'x=(old keep); f(){ local -In x=new; echo "$? ${x[@]}"; }; f; echo "${x[@]}"', "1 old keep\nold keep\n"],
  ["associative array", 'declare -A x=([0]=old [key]=keep); declare -n x=new; echo "$? ${x[0]} ${x[key]}"; declare -p x', '1 old keep\ndeclare -A x=([0]="old" [key]="keep" )\n'],
  ["unassigned array", 'declare -a x; declare -n x=new; echo "$?"; declare -p x', "1\ndeclare -a x\n"],
  ["no assignment", 'x=(old keep); declare -n x; echo "$?"; declare -p x', '1\ndeclare -a x=([0]="old" [1]="keep")\n'],
  ["later valid operand", 'x=(old keep); declare -n x=new ref=target; echo "$?"; ref=ok; echo "$target ${x[@]}"', "1\nok old keep\n"],
] as const) {
  test(`nameref declaration preserves an existing array: ${label}`, async context => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, stdout);
    assert.ok(result.stderr.includes("x: reference variable cannot be an array"), result.stderr);
  });
}

test("failed nameref conversion preserves array attributes and later assignments", async context => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const result = await session.exec("x=(old keep); declare -n x=new");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "shell: line 1: declare: x: reference variable cannot be an array\n");

  const after = await session.exec('declare -p x; x=wrong; args "${x[@]}" "${new-unset}"');
  assert.equal(after.exitCode, 0);
  assert.equal(after.stderr, "");
  assert.equal(after.stdout, 'declare -a x=([0]="old" [1]="keep")\n["wrong","keep","unset"]');
});

test("a new local nameref can shadow an outer array", async context => {
  const { shell, commands } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) commands.register(command);
  const result = await shell.exec('x=(old keep); f(){ local -n x=new; echo "$?"; x=changed; }; f; echo "${x[@]} $new"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0\nold keep changed\n");
});
