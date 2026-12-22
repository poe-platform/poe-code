import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.3.20 behavior with LC_ALL=C; diagnostic prefix normalized.
for (const [label, source, stdout, stderr] of [
  ["explicit indexed declaration", "declare -n rows; declare -a rows; rows[0]=invoice", 'declare -a rows=([0]="invoice")\n["1","invoice"]', ""],
  ["compound assignment", "declare -n rows; rows=(invoice receipt)", 'declare -a rows=([0]="invoice" [1]="receipt")\n["2","invoice","receipt"]', "shell: line 1: warning: rows: removing nameref attribute\n"],
  ["empty compound assignment", "declare -n rows; rows=()", 'declare -a rows=()\n["0"]', "shell: line 1: warning: rows: removing nameref attribute\n"],
  ["compound append", "declare -n rows; rows+=(invoice)", 'declare -a rows=([0]="invoice")\n["1","invoice"]', "shell: line 1: warning: rows: removing nameref attribute\n"],
  ["compound declaration", "declare -n rows; declare -a rows=(invoice receipt)", 'declare -a rows=([0]="invoice" [1]="receipt")\n["2","invoice","receipt"]', ""],
  ["typeset declaration", "declare -n rows; typeset -a rows; rows=(invoice)", 'declare -a rows=([0]="invoice")\n["1","invoice"]', ""],
  ["ordinary indexed array", "declare -a rows; rows[0]=invoice", 'declare -a rows=([0]="invoice")\n["1","invoice"]', ""],
  ["bound reference", "declare -n rows=target", 'declare -n rows="target"\n["0"]', ""],
] as const) {
  test(`unbound nameref array conversion: ${label}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`${source}; declare -p rows; [[ -R rows ]] && unset -n rows; args "\${#rows[@]}" "\${rows[@]}"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, stderr);
  });
}
