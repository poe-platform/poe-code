import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// GNU Bash consumes the record before reporting a readonly read destination.
for (const [name, source, stdout] of [
  ["descriptor nameref", "if read -u 3 ref; then say accepted; else say recovered; fi; read -u 3 line; say \"next [$line]\"", "recovered\nnext [next]\n"],
  ["direct descriptor element", "if read -u 3 'row[1]'; then say accepted; else say recovered; fi; read -u 3 line; say \"next [$line]\"", "recovered\nnext [next]\n"],
  ["ordinary here-string", "read ref <<< new || say recovered", "recovered\n"],
  ["chained nameref", "declare -n outer=ref; read -u 3 outer || say recovered; read -u 3 line; say \"next [$line]\"", "recovered\nnext [next]\n"],
  ["descriptor partial assignment", "last=old; read -u 3 first ref last; say \"$? [$first] [$last]\"; read -u 3 line; say \"next [$line]\"", "2 [new] [old]\nnext [next]\n"],
] as const) {
  test(`read readonly array: ${name}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`declare -ar row=(old tail); declare -n ref='row[1]'; exec 3<<< $'new two three\\nnext'; ${source}; say "row [\${row[*]}]"`);
    assert.equal(result.stdout, `${stdout}row [old tail]\n`);
    assert.equal(result.stderr, "shell: line 1: row: readonly variable\n");
    assert.equal(result.exitCode, 0);
  });
}
