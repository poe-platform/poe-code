import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash outputs; maintained tests run entirely in memory.
for (const declaration of ["declare", "typeset", "local", "readonly"]) {
  for (const kind of ["a", "A"]) {
    for (const append of [false, true]) {
      for (const position of [0, 1, 2]) {
        test(`${declaration} -${kind} compound ${append ? "append" : "assignment"} at operand ${position}`, async t => {
          const { shell } = setup();
          t.after(() => shell.dispose());
          const value = kind === "A" ? '[key]="$((++i))"' : '"$((++i))"';
          const operands = ['b="$((++i))"', 'c="$((++i))"'];
          operands.splice(position, 0, `a${append ? "+" : ""}=(${value})`);
          const body = `${declaration} -${kind} ${operands.join(" ")}; args "$i" "\${a[${kind === "A" ? "key" : "0"}]}" "\${b[0]}" "\${c[0]}"`;
          const result = await shell.exec(`i=0; ${declaration === "local" ? `f(){ ${body}; }; f` : body}`);
          const expected = position === 0 ? ["3", "1", "2", "3"] : position === 1 ? ["3", "2", "1", "3"] : ["3", "3", "1", "2"];
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, JSON.stringify(expected), ""]);
        });
      }
    }
  }
}

for (const [name, source, expected] of [
  ["minimal arithmetic order", 'i=0; declare -a a=("$((++i))") b="$((++i))"; args "$i" "${a[0]}" "${b[0]}"', ["2", "1", "2"]],
  ["existing indexed append", 'a=(old); i=0; declare -a a+=("$((++i))") b="$((++i))"; args "$i" "${a[@]}" "${b[0]}"', ["2", "old", "1", "2"]],
  ["existing associative append", 'declare -A a=([keep]=old); i=0; declare -A a+=([key]="$((++i))") b="$((++i))"; args "$i" "${a[keep]}" "${a[key]}" "${b[0]}"', ["2", "old", "1", "2"]],
  ["earlier scalar publication", 'v=old; declare -a v=new a=("$v"); args "$v" "${a[0]}"', ["new", "old"]],
  ["parameter assignment visibility", 'unset v; declare -a a=("${v:=fallback}") b="$v"; args "$v" "${a[0]}" "${b[0]}"', ["fallback", "fallback", "fallback"]],
  ["local restoration", 'v=old; a=(outer); f(){ local -a v=new a=("$v") b="$v"; args "$v" "${a[0]}" "${b[0]}"; }; f; args "$v" "${a[0]}"', '["new","old","old"]["old","outer"]'],
  ["global declaration", 'v=old; f(){ local v=inner; declare -ga v=new a=("$v") b="$v"; args "$v" "${a[0]}" "${b[0]}"; }; f; args "$v"', '["new","inner","inner"]["old"]'],
  ["quoted control", 'i=0; declare -a "a=($((++i)))" b="$((++i))"; args "$i" "${a[0]}" "${b[0]}"', ["2", "1", "2"]],
  ["scalar control", 'i=0; declare -a a="$((++i))" b="$((++i))"; args "$i" "${a[0]}" "${b[0]}"', ["2", "1", "2"]],
  ["lexical fields", 'v="one two"; declare -a a=("$v" $v "" "[2]=literal" {x,y}) b=done; args "${a[@]}" "$b"', ["one two", "one", "two", "", "[2]=literal", "x", "y", "done"]],
] as const) {
  test(`compound declaration expansion: ${name}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, typeof expected === "string" ? expected : JSON.stringify(expected), ""]);
  });
}

test("compound declaration retains raw bytes and bounded fields", async t => {
  const { shell } = setup({ limits: { maxExpansionBytes: 1024 * 1024 } });
  t.after(() => shell.dispose());
  shell.commands.register(createPrintfCommand());
  const result = await shell.exec("v=$'\\377'; declare -a a=(\"$v\" \"\") b=done; printf '%s\\n' \"${a[@]}\" \"$b\"");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual([...result.stdoutBytes], [255, 10, 10, 100, 111, 110, 101, 10]);
});
