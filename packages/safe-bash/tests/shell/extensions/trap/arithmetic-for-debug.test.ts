import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "../../helpers.js";

// Recorded GNU Bash 5.2/5.3 expectations; tests run entirely in memory.
const cases = [
  ["zero", "for ((i=0;i<0;i++)); do :; done", "end:3:0\n",
    "D:<((i=0))>:0\nD:<((i<0))>:0\nD:<trap - DEBUG>:0\n"],
  ["one", "for ((i=0;i<1;i++)); do :; done", "end:6:1\n",
    "D:<((i=0))>:0\nD:<((i<1))>:0\nD:<:>:0\nD:<((i++))>:0\nD:<((i<1))>:1\nD:<trap - DEBUG>:1\n"],
  ["three", "for ((i=0;i<3;i++)); do :; done", "end:12:3\n",
    "D:<((i=0))>:0\nD:<((i<3))>:0\nD:<:>:0\nD:<((i++))>:0\nD:<((i<3))>:1\nD:<:>:1\nD:<((i++))>:1\nD:<((i<3))>:2\nD:<:>:2\nD:<((i++))>:2\nD:<((i<3))>:3\nD:<trap - DEBUG>:3\n"],
  ["continue", "for ((i=0;i<3;i++)); do continue; done", "end:12:3\n",
    "D:<((i=0))>:0\nD:<((i<3))>:0\nD:<continue>:0\nD:<((i++))>:0\nD:<((i<3))>:1\nD:<continue>:1\nD:<((i++))>:1\nD:<((i<3))>:2\nD:<continue>:2\nD:<((i++))>:2\nD:<((i<3))>:3\nD:<trap - DEBUG>:3\n"],
  ["break", "for ((i=0;i<3;i++)); do break; done", "end:4:0\n",
    "D:<((i=0))>:0\nD:<((i<3))>:0\nD:<break>:0\nD:<trap - DEBUG>:0\n"],
  ["no-init", "for ((;i<3;i++)); do :; done", "end:12:3\n",
    "D:<((1))>:0\nD:<((i<3))>:0\nD:<:>:0\nD:<((i++))>:0\nD:<((i<3))>:1\nD:<:>:1\nD:<((i++))>:1\nD:<((i<3))>:2\nD:<:>:2\nD:<((i++))>:2\nD:<((i<3))>:3\nD:<trap - DEBUG>:3\n"],
  ["no-test", "for ((i=0;;i++)); do ((i==2)) && break; done", "end:11:2\n",
    "D:<((i=0))>:0\nD:<((1))>:0\nD:<((i==2))>:0\nD:<((i++))>:0\nD:<((1))>:1\nD:<((i==2))>:1\nD:<((i++))>:1\nD:<((1))>:2\nD:<((i==2))>:2\nD:<break>:2\nD:<trap - DEBUG>:2\n"],
  ["no-update", "for ((i=0;i<3;)); do ((i++)); done", "end:12:3\n",
    "D:<((i=0))>:0\nD:<((i<3))>:0\nD:<((i++))>:0\nD:<((1))>:1\nD:<((i<3))>:1\nD:<((i++))>:1\nD:<((1))>:2\nD:<((i<3))>:2\nD:<((i++))>:2\nD:<((1))>:3\nD:<((i<3))>:3\nD:<trap - DEBUG>:3\n"],
  ["word-control", "for i in 0 1 2; do :; done", "end:7:2\n",
    undefined],
  ["while-control", "while ((i<3)); do ((i++)); done", "end:8:3\n",
    "D:<((i<3))>:0\nD:<((i++))>:0\nD:<((i<3))>:1\nD:<((i++))>:1\nD:<((i<3))>:2\nD:<((i++))>:2\nD:<((i<3))>:3\nD:<trap - DEBUG>:3\n"],
] as const;

for (const [name, loop, ending, trace] of cases) {
  for (const tracing of [false, true]) {
    if (tracing && trace === undefined) continue;
    test(`arithmetic for DEBUG: ${name}, trace=${tracing}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const action = tracing ? '((hits+=1)); say "D:<$BASH_COMMAND>:$i"' : "((hits+=1))";
      const result = await shell.exec(`hits=0; i=0; trap '${action}' DEBUG; ${loop}; trap - DEBUG; say "end:$hits:$i"`);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, (tracing ? trace : "") + ending);
      assert.equal(result.exitCode, 0);
    });
  }
}

// Additional expectations recorded from GNU Bash 5.2.
for (const [name, source, stdout, exitCode] of [
  ["previous status",
    `i=9; trap 'say "D:<$BASH_COMMAND>:$i:$?"' DEBUG; false; for ((i=0;i<2;i++)); do false; done; trap - DEBUG`,
    "D:<false>:9:0\nD:<((i=0))>:9:1\nD:<((i<2))>:0:1\nD:<false>:0:1\nD:<((i++))>:0:1\nD:<((i<2))>:1:1\nD:<false>:1:1\nD:<((i++))>:1:1\nD:<((i<2))>:2:1\nD:<trap - DEBUG>:2:1\n", 0],
  ["header whitespace",
    `i=9; trap 'say "D:<$BASH_COMMAND>:$i"' DEBUG; for (( i = 0 ; i < 1 ; i++ )); do :; done; trap - DEBUG`,
    "D:<((i = 0 ))>:9\nD:<((i < 1 ))>:0\nD:<:>:0\nD:<((i++ ))>:0\nD:<((i < 1 ))>:1\nD:<trap - DEBUG>:1\n", 0],
  ["empty header",
    `i=9; trap 'say "D:<$BASH_COMMAND>:$i"' DEBUG; for ((;;)); do break; done; trap - DEBUG`,
    "D:<((1))>:9\nD:<((1))>:9\nD:<break>:9\nD:<trap - DEBUG>:9\n", 0],
  ["handler changes header inputs",
    `i=7; trap 'say "D:<$BASH_COMMAND>:$i"; ((i+=1))' DEBUG; for ((i+=1;i<11;i++)); do :; done; trap - DEBUG; say "end:$i"`,
    "D:<((i+=1))>:7\nD:<((i<11))>:9\nD:<:>:10\nD:<((i++))>:11\nD:<((i<11))>:13\nD:<trap - DEBUG>:14\nend:15\n", 0],
  ["handler installed in body",
    `for ((i=0;i<2;i++)); do trap 'say "D:<$BASH_COMMAND>:$i"' DEBUG; done; trap - DEBUG`,
    "D:<((i++))>:0\nD:<((i<2))>:1\nD:<trap 'say \"D:<$BASH_COMMAND>:$i\"' DEBUG>:1\nD:<((i++))>:1\nD:<((i<2))>:2\nD:<trap - DEBUG>:2\n", 0],
  ["handler exits before initialization",
    `i=9; trap 'exit 7' DEBUG; for ((i=0;i<1;i++)); do :; done; say unreachable`,
    "", 7],
  ["extdebug skips ((i=0))",
    `i=5; shopt -s extdebug; trap 'say "D:<$BASH_COMMAND>:$i"; if [[ $BASH_COMMAND == "((i=0))" ]]; then i=5; false; fi' DEBUG; for ((i=0;i<1;i++)); do :; done; trap - DEBUG; say "end:$i"`,
    "D:<((i=0))>:5\nD:<((i<1))>:5\nD:<trap - DEBUG>:5\nend:5\n", 0],
  ["extdebug skips ((i<1))",
    `i=5; shopt -s extdebug; trap 'say "D:<$BASH_COMMAND>:$i"; if [[ $BASH_COMMAND == "((i<1))" ]]; then i=5; false; fi' DEBUG; for ((i=0;i<1;i++)); do :; done; trap - DEBUG; say "end:$i"`,
    "D:<((i=0))>:5\nD:<((i<1))>:0\nD:<trap - DEBUG>:5\nend:5\n", 0],
  ["extdebug skips ((i++))",
    `i=5; shopt -s extdebug; trap 'say "D:<$BASH_COMMAND>:$i"; if [[ $BASH_COMMAND == "((i++))" ]]; then i=5; false; fi' DEBUG; for ((i=0;i<1;i++)); do :; done; trap - DEBUG; say "end:$i"`,
    "D:<((i=0))>:5\nD:<((i<1))>:0\nD:<:>:0\nD:<((i++))>:0\nD:<((i<1))>:5\nD:<trap - DEBUG>:5\nend:5\n", 0],
] as const) {
  test(`arithmetic for DEBUG: ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, exitCode);
  });
}
