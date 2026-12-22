import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash behavior: an element nameref cannot take another selector.
for (const [name, declaration, destination, expected, diagnostic] of [
  ["element reference", "declare -n ref='row[key]'", "ref[extra]", "rejected:1\ncount 1 key old\n", "row[key]"],
  ["chained element reference", "declare -n inner='row[key]'; declare -n ref=inner", "ref[extra]", "rejected:1\ncount 1 key old\n", "row[key]"],
  ["whole array reference", "declare -n ref=row", "ref[key]", "accepted\ncount 1 key new\n", ""],
  ["element reference without a selector", "declare -n ref='row[key]'", "ref", "accepted\ncount 1 key new\n", ""],
  ["literal bracket key", "declare -n ref=row", "ref[key][extra]", "accepted\ncount 2 key old\n", ""],
] as const) {
  test(`read subscript: ${name}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`declare -A row=([key]=old); ${declaration}; if read '${destination}' <<< new; then say accepted; else say "rejected:$?"; fi; say "count \${#row[@]} key \${row[key]}"; say "literal [\${row['key][extra']}]"`);
    assert.equal(result.stdout, `${expected}literal [${name === "literal bracket key" ? "new" : ""}]\n`);
    assert.equal(result.stderr, diagnostic ? `shell: line 1: read: \`${diagnostic}': not a valid identifier\n` : "");
    assert.equal(result.exitCode, 0);
  });
}

for (const options of ["", "-u 0"]) {
  test(`read ${options} rejects an extra selector after consuming input and assigning earlier fields`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`declare -A row=([key]=old); declare -n ref='row[key]'; last=old; read ${options} first 'ref[extra]' last; say "$? $first $last \${#row[@]} \${row[key]}"; read next; say "$next"`, { stdin: "one two three\nnext\n" });
    assert.equal(result.stdout, "1 one old 1 old\nnext\n");
    assert.equal(result.stderr, "shell: line 1: read: `row[key]': not a valid identifier\n");
    assert.equal(result.exitCode, 0);
  });
}
