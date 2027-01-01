import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2/5.3 behavior; tests use only the in-memory shell.
for (const [source, stdout, diagnostic] of [
  ["record=value; declare -n ref='record[2]'; unset ref; printf 'rc=%s;record=%s\\n' \"$?\" \"$record\"", "rc=0;record=value\n", ""],
  ["declare record; i=1; declare -n ref='record[i++]'; unset ref; printf 'rc=%s;i=%s\\n' \"$?\" \"$i\"", "rc=0;i=2\n", ""],
  ["declare -a record; declare -n ref='record[-1]'; unset ref; printf 'rc=%s\\n' \"$?\"", "rc=0\n", "unset: [-1]: bad array subscript"],
] as const) {
  test(`element nameref unset: ${source}`, async t => {
    const { shell, commands, fs } = setup({ cwd: "/", env: { LC_ALL: "C.UTF-8" }, extensions: [arraysExtension()] });
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    commands.register(createPrintfCommand());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, diagnostic ? `shell: line 1: ${diagnostic}\n` : "");
    assert.equal(result.exitCode, 0);
  });
}

for (const option of ["", "-v"]) {
  for (const operand of ["ref", "chain"]) {
    for (const [declaration, selector, value, nextIndex, diagnostic] of [
      ["record=value", "2", "value", 1, ""],
      ["declare record", "2", "missing", 1, ""],
      ["declare -i record", "i++", "missing", 2, ""],
      ["record=value", "i++", "value", 2, ""],
      ["record=value", "-1", "value", 1, ""],
      ["declare record", "@", "missing", 1, ""],
      ["record=value", "*", "value", 1, ""],
      ["unset record", "i++", "missing", 1, ""],
      ["declare -a record", "-1", "missing", 1, "unset: [-1]: bad array subscript"],
      ["record=(zero one)", "-1", "zero", 1, ""],
      ["record=(zero one)", "i++", "zero", 2, ""],
      ["record=value", "0", "missing", 1, ""],
    ] as const) {
      test(`unset ${option} ${operand} -> ${declaration} [${selector}]`, async t => {
        const { shell, fs } = setup();
        t.after(async () => { await shell.dispose(); await fs.destroy(); });
        const result = await shell.exec(`${declaration}; i=1; declare -n ref='record[${selector}]' chain=ref; ` +
          `if unset ${option} ${operand}; then say "success:$?"; else say "failure:$?"; fi; ` +
          'say "i=$i;record=${record[*]-missing}"; declare -p ref chain; [[ -R ref && -R chain ]]');
        assert.equal(result.stdout, `success:0\ni=${nextIndex};record=${value}\ndeclare -n ref="record[${selector}]"\ndeclare -n chain="ref"\n`);
        assert.equal(result.stderr, diagnostic ? `shell: line 1: ${diagnostic}\n` : "");
        assert.equal(result.exitCode, 0);
      });
    }
  }

  for (const operand of ["record", "whole"]) {
    for (const [declaration, selector, value, nextIndex, diagnostic] of [
      ["record=value", "2", "value", 1, "record: not an array variable"],
      ["declare record", "i++", "missing", 2, "record: not an array variable"],
      ["record=value", "@", "value", 1, "record: not an array variable"],
      ["declare -a record", "-1", "missing", 1, "record[-1]: bad array subscript"],
    ] as const) {
      test(`explicit unset ${option} ${operand}[${selector}] still fails: ${declaration}`, async t => {
        const { shell, fs } = setup();
        t.after(async () => { await shell.dispose(); await fs.destroy(); });
        const result = await shell.exec(`${declaration}; i=1; declare -n whole=record; ` +
          `if unset ${option} '${operand}[${selector}]'; then say "success:$?"; else say "failure:$?"; fi; ` +
          'say "i=$i;record=${record[*]-missing}"; declare -p whole; [[ -R whole ]]');
        assert.equal(result.stdout, `failure:1\ni=${nextIndex};record=${value}\ndeclare -n whole="record"\n`);
        assert.equal(result.stderr, `shell: line 1: unset: ${diagnostic}\n`);
        assert.equal(result.exitCode, 0);
      });
    }
  }
}

for (const operand of ["ref", "chain"]) {
  test(`unset -n ${operand} removes only that reference without evaluating its element`, async t => {
    const { shell, fs } = setup();
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const result = await shell.exec("record=value; i=1; declare -n ref='record[i++]' chain=ref; " +
      `unset -n ${operand}; say "$? $i $record"; [[ ! -R ${operand} ]]`);
    assert.equal(result.stdout, "0 1 value\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

for (const operands of ["'record[2]' ref", "ref 'record[2]'"]) {
  test(`successful element nameref unset preserves another operand's failure: ${operands}`, async t => {
    const { shell, fs } = setup();
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const result = await shell.exec("record=value; declare -n ref='record[2]'; " +
      `unset ${operands}; say "$? $record"; [[ -R ref ]]`);
    assert.equal(result.stdout, "1 value\n");
    assert.equal(result.stderr, "shell: line 1: unset: record: not an array variable\n");
    assert.equal(result.exitCode, 0);
  });
}
