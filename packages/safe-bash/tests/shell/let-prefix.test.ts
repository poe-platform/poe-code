import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";

// Recorded GNU Bash 5.2 results with LC_ALL=C. No native commands run here.
for (const extensions of [[], [arraysExtension()]]) {
  for (const [name, source, stdout, value, status] of [
    ["compound assignment", 'x=10; x=20 let x+=2; echo "$x"', "22\n", "22", 0],
    ["unchanged temporary value is still a write", 'x=10; x=20 let x=x', "", "20", 0],
    ["read-only temporary input", 'x=10; x=20 let y=x+2; echo "$y"', "22\n", "10", 0],
    ["zero result", 'x=10; x=20 let x=0', "", "0", 1],
    ["short-circuited write", 'x=10; x=20 let "0 && x++"', "", "10", 1],
    ["previously absent variable", 'x=20 let x+=2', "", "22", 0],
    ["sequential writes", 'x=10; x=20 let "x+=2" "x+=3"', "", "25", 0],
    ["enclosing function prefix", 'x=10; f() { x=20 let x+=2; echo "$x"; }; x=15 f', "22\n", "10", 0],
  ] as const) {
    test(`let prefix (${extensions.length} array extensions): ${name}`, async t => {
      const { shell, commands } = setup({ extensions, env: { LC_ALL: "C" } });
      for (const command of basicCommands()) commands.register(command);
      t.after(() => shell.dispose());
      const result = await shell.exec(source + '; result=$?; declare -p x; exit "$result"');
      assert.equal(result.stdout, `${stdout}declare -- x="${value}"\n`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, status);
    });
  }
}

for (const [declaration, expected] of [
  ["declare -i x=10", 'declare -i x="22"\n'],
  ["export x=10", 'declare -x x="22"\n'],
  ["x=10; set -a", 'declare -x x="22"\n'],
  ["x=([0]=10 [4]=30)", 'declare -a x=([0]="22" [4]="30")\n'],
  ["declare -A x=([0]=10 [key]=30)", 'declare -A x=([0]="22" [key]="30" )\n'],
  ["y=10; declare -n x=y", 'declare -n x="y"\n'],
] as const) {
  test(`let prefix retains the caller binding: ${declaration}`, async t => {
    const { shell, commands } = setup();
    for (const command of basicCommands()) commands.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(`${declaration}; x=20 let 'x+=2' 'y=x'; echo "$y"; declare -p x`);
    assert.equal(result.stdout, `22\n${expected}`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("let prefix retains writes before a later arithmetic error", async t => {
  const { shell, commands } = setup();
  for (const command of basicCommands()) commands.register(command);
  t.after(() => shell.dispose());
  const result = await shell.exec('x=10; x=20 let "x+=2" "1/0"; result=$?; declare -p x; exit "$result"');
  assert.equal(result.stdout, 'declare -- x="22"\n');
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /division by 0/u);
});

for (const dispatch of ["builtin let", "command let"]) {
  test(`let prefix survives ${dispatch} dispatch`, async t => {
    const { shell, commands } = setup();
    for (const command of basicCommands()) commands.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(`x=10; x=20 ${dispatch} x+=2; echo "$x"`);
    assert.equal(result.stdout, "22\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("let keeps the temporary scalar visible after writing an array-backed prefix", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('x=(10 30); x=20 let "x+=2" "y=x[1]"; declare -p x y');
  assert.equal(result.stdout, 'declare -a x=([0]="22" [1]="30")\ndeclare -- y="0"\n');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
