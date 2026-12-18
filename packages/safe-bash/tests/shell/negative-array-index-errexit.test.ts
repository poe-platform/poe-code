import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 results (LC_ALL=C). Invalid negative reads under
// errexit abort expansion even when the command is in an if condition or OR list.
for (const [name, source, stdout, exitCode, diagnostic] of [
  ["invalid negative index", 'set -e; a=(one two); for v in first ${a[-10]} last; do say "$v"; done; say published', "", 1, true],
  ["errexit disabled", 'a=(one two); for v in first ${a[-10]} last; do say "$v"; done; say published', "first\nlast\npublished\n", 0, true],
  ["missing positive index", 'set -e; a=(one two); for v in first ${a[10]} last; do say "$v"; done; say published', "first\nlast\npublished\n", 0, false],
  ["valid negative index", 'set -e; a=(one two); for v in first ${a[-1]} last; do say "$v"; done; say published', "first\ntwo\nlast\npublished\n", 0, false],
  ["loop in OR list", 'set -e; a=(one two); for v in first ${a[-10]} last; do say "$v"; done || say handled; say published', "", 1, true],
  ["loop in if condition", 'set -e; a=(one two); if for v in first ${a[-10]} last; do say "$v"; done; then say done; fi; say published', "", 1, true],
  ["simple command in OR list", 'set -e; a=(one two); say "${a[-10]}" || say handled; say published', "", 1, true],
] as const) {
  test(`negative array index with errexit: ${name}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stderr, diagnostic ? "shell: line 1: a: bad array subscript\n" : "");
  });
}

for (const errexit of [false, true]) {
  test(`invalid negative subscript is evaluated once: errexit=${errexit}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`set ${errexit ? "-e" : "+e"}; a=(one two); i=-10; trap 'say "index=$i status=$?"' EXIT; for v in first \${a[i++]} last; do say "$v"; done; say published`);
    assert.equal(result.stdout, errexit ? "index=-9 status=1\n" : "first\nlast\npublished\nindex=-9 status=0\n");
    assert.equal(result.exitCode, errexit ? 1 : 0);
    assert.equal(result.stderr, "shell: line 1: a: bad array subscript\n");
  });
}
