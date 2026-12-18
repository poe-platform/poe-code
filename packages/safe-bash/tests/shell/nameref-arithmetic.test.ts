import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded with GNU Bash 5.2.21, LC_ALL=C.
test("arithmetic nameref increment resolves the read and write subscripts separately", async context => {
  const { shell, commands } = setup();
  for (const command of basicCommands()) commands.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec('i=0; a=(3 4); declare -n r=\'a[i++]\'; ((r++)); echo "$i ${a[@]}"');
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "2 3 4\n");
  assert.equal(result.exitCode, 0);
});

for (const [expression, expected] of [
  ["r++", "3|2|3 4 8\n"],
  ["++r", "4|2|3 4 8\n"],
  ["r--", "3|2|3 2 8\n"],
  ["--r", "2|2|3 2 8\n"],
  ["r+=5", "8|2|3 8 8\n"],
  ["r=9", "9|1|9 4 8\n"],
  ["r+=(i=2)", "5|3|3 4 5\n"],
  ["outer++", "3|2|3 4 8\n"],
  ["a[i++]++", "3|1|4 4 8\n"],
  ["a[i++]+=5", "8|1|8 4 8\n"],
] as const) {
  test(`arithmetic subscript read/write ordering: ${expression}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`i=0; a=(3 4 8); declare -n r='a[i++]' outer=r;
      v=$(( ${expression} )); say "$v|$i|\${a[*]}"`);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
    assert.equal(result.exitCode, 0);
  });
}

for (const [declaration, expression] of [
  ["declare -n ref='a[0]'", "((ref[1]++))"],
  ["declare -n element='a[0]' ref=element", "((ref[1]++))"],
  ["declare -n ref='a[0]'", 'let "ref[1]++"'],
] as const) {
  test(`arithmetic rejects a second element subscript: ${declaration}; ${expression}`, async context => {
    const { shell, commands } = setup();
    for (const command of basicCommands()) commands.register(command);
    context.after(() => shell.dispose());
    const result = await shell.exec(`a=(1 2); ${declaration}; ${expression}; echo "$? \${a[@]}"`);
    assert.equal(result.stdout, "1 1 2\n");
    assert.equal(result.exitCode, 0);
    assert.ok(result.stderr.includes("not a valid identifier"), result.stderr);
  });
}

for (const declaration of ["declare -n ref=a", "declare -n array=a ref=array"]) {
  test(`arithmetic indexes a whole-array nameref: ${declaration}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`a=(1 2); ${declaration}; ((ref[1]++)); say "$? \${a[@]}"`);
    assert.equal(result.stdout, "0 1 3\n");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
  });
}
