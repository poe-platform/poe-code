import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { streamCommands } from "../../src/commands/streams.js";
import { setup } from "./helpers.js";

// Recorded with GNU Bash 5.2.21, LC_ALL=C, in a fresh directory per case.
for (const [name, source, stdout] of [
  ["indexed allocation", 'exec {a[0]}>result; printf hi >&${a[0]}; exec {a[0]}>&-; cat result', "hi"],
  ["indexed close", 'exec 3>result; a[0]=3; exec {a[0]}>&-; printf %s done', "done"],
  ["scalar control", 'exec {a}>result; printf hi >&$a; exec {a}>&-; cat result', "hi"],
  ["close releases and reuses the selected descriptor", 'exec {a[2]}>result; old=${a[2]}; exec {a[2]}>&-; (: >&$old) 2>/dev/null; echo "$?"; exec {a[1]}>other; echo "$old/${a[1]}/${a[2]}"', "1\n10/10/10\n"],
  ["close selects the array element", 'exec 3>first 4>second; a=(3 4); exec {a[1]}>&-; printf kept >&3; (: >&4) 2>/dev/null; echo "$?"; cat first second', "1\nkept"],
  ["arithmetic subscripts evaluate once", 'i=1; exec {a[i++]}>result; echo "$i/${a[1]}"; i=1; exec {a[i++]}>&-; echo "$i"; (: >&${a[1]}) 2>/dev/null; echo "$?"', "2/10\n2\n1\n"],
  ["expanded and nested subscripts", 'i=2; b=(2); exec {a[$i]}>result; printf hi >&${a[2]}; exec {a[b[0]]}>&-; cat result', "hi"],
  ["negative subscript", 'a=(old old); exec {a[-1]}>result; printf hi >&${a[1]}; exec {a[-1]}>&-; cat result', "hi"],
  ["indexed input", 'exec {a[1]}<<<hello; read -r value <&${a[1]}; exec {a[1]}<&-; echo "$value"; (: <&${a[1]}) 2>/dev/null; echo "$?"', "hello\n1\n"],
  ["array nameref", 'declare -n ref=a; exec {ref[1]}>result; printf hi >&${a[1]}; exec {ref[1]}>&-; cat result', "hi"],
  ["element nameref control", 'declare -n ref="a[1]"; exec {ref}>result; printf hi >&${a[1]}; exec {ref}>&-; (: >&${a[1]}) 2>/dev/null; echo "$?"; cat result', "1\nhi"],
  ["readonly allocation does not leak", 'a=(old); readonly a; : 2>/dev/null {a[0]}>result; echo "$?/${a[0]}"; exec {next}>other; echo "$next"', "1/old\n10\n"],
  ["readonly array can close a descriptor", 'exec 3>result; a=(3); readonly a; exec {a[0]}>&-; (: >&3) 2>/dev/null; echo "$?"', "1\n"],
  ["unset close is ambiguous even with nounset", 'set -u; : 2>/dev/null {a[1]}>&-; echo "$?"', "1\n"],
  ["allocation skips occupied descriptors", 'exec 10>occupied; exec {a[0]}>result; echo "${a[0]}"; exec {a[0]}>&-; printf kept >&10; cat occupied', "11\nkept"],
  ["temporary close restores the descriptor", 'exec {a[0]}>result; : {a[0]}>&-; printf kept >&${a[0]}; exec {a[0]}>&-; cat result', "kept"],
  ["varredir_close releases indexed allocation", 'shopt -s varredir_close; : {a[0]}>result; (: >&${a[0]}) 2>/dev/null; echo "$?"; exec {a[1]}>other; echo "${a[0]}/${a[1]}"', "1\n10/10\n"],
  ["quoted and spaced names stay arguments", 'echo "{a[0]}">result; echo {a[0]} >>result; cat result', "{a[0]}\n{a[0]}\n"],
] as const) {
  test(`named descriptor: ${name}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    for (const command of [...basicCommands(), ...streamCommands().filter(command => command.name === "cat")]) shell.register(command);
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
}

test("indexed coprocess close delivers EOF after two messages", { timeout: 3000 }, async context => {
  const { shell } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec('coproc C { while IFS= read -r line; do echo "$line"; done; }; pid=$C_PID; echo first >&${C[1]}; read -r first <&${C[0]}; echo second >&${C[1]}; read -r second <&${C[0]}; exec {C[1]}>&-; wait "$pid"; echo "$?/$first/$second"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0/first/second\n");
});
