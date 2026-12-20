import assert from "node:assert/strict";
import test from "node:test";
import { printfCommand } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 results with LC_ALL=C.
for (const [initial, assignment, local, global] of [
  ["item=(outer tail)", "item=changed", 'declare -a item=([0]="changed")', "outer tail"],
  ["item=(outer tail)", "item+=changed", 'declare -a item=([0]="innerchanged")', "outer tail"],
  ["item=(outer tail)", "item=", 'declare -a item=([0]="")', "outer tail"],
  ["item=outer", "item=changed", 'declare -- item="inner"', "changed"],
  ["item=outer", "item+=changed", 'declare -- item="inner"', "outerchanged"],
  ["declare -A item=([0]=outer [key]=tail)", "item=changed", 'declare -- item="inner"', "changed tail"],
  ["declare -A item=([0]=outer [key]=tail)", "item+=changed", 'declare -- item="inner"', "outerchanged tail"],
  ["item=(outer tail)", "item=(changed)", 'declare -- item="inner"', "changed"],
] as const) {
  test(`global declaration with hidden ${initial}: ${assignment}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`
      ${initial}
      work() { local item=inner; declare -g ${assignment}; declare -p item; }
      work
      say "\${item[*]}"
    `);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${local}\n${global}\n`);
  });
}

test("hidden indexed global keeps declaration attributes while the innermost local receives the assignment", async t => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());
  const result = await shell.exec(`
    item=(outer tail)
    outer() { local item=(middle keep); inner; declare -p item; }
    inner() { local item=(inner localtail); declare -gu item+=changed; declare -p item; }
    outer
    declare -p item
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, 'declare -a item=([0]="innerchanged" [1]="localtail")\ndeclare -a item=([0]="middle" [1]="keep")\ndeclare -au item=([0]="outer" [1]="tail")\n');
});

test("scalar-form global array append preserves local bytes", async t => {
  const { shell, commands } = setup({ env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());
  commands.register(printfCommand);
  const result = await shell.exec(`
    item=(outer tail)
    work() { local item=$'\\xff'; declare -g item+=$'\\xfe'; printf '%s\\n' "$item"; }
    work
    say "\${item[*]}"
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdoutBytes, new Uint8Array([255, 254, 10, ...new TextEncoder().encode("outer tail\n")]));
});
