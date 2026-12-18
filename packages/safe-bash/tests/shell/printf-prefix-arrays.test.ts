import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior with LC_ALL=C; no native shell runs here.
for (const { name, script, stdout } of [
  {
    name: "implicit first element",
    script: 'x=(old keep); x=temp printf -v x new',
    stdout: 'new keep\ndeclare -a x=([0]="new" [1]="keep")\n',
  },
  {
    name: "explicit second element",
    script: 'x=(old keep); x=temp printf -v "x[1]" new',
    stdout: 'old new\ndeclare -a x=([0]="old" [1]="new")\n',
  },
  {
    name: "sparse array through builtin",
    script: 'x=([0]=old [4]=keep); x=temp builtin printf -v "x[2]" new',
    stdout: 'old new keep\ndeclare -a x=([0]="old" [2]="new" [4]="keep")\n',
  },
  {
    name: "negative index uses the temporary scalar maximum",
    script: 'x=(old keep); x=temp command printf -v "x[-1]" new',
    stdout: 'new keep\ndeclare -a x=([0]="new" [1]="keep")\n',
  },
  {
    name: "subscript reads the temporary value",
    script: 'x=(old keep); x=1 printf -v "x[x]" new',
    stdout: 'old new\ndeclare -a x=([0]="old" [1]="new")\n',
  },
  {
    name: "integer array attributes",
    script: 'declare -ai x=(1 9); x=temp printf -v "x[1]" 3+4',
    stdout: '1 7\ndeclare -ai x=([0]="1" [1]="7")\n',
  },
  {
    name: "associative scalar destination",
    script: 'declare -A x=([0]=old [key]=keep); x=temp printf -v x new',
    stdout: 'new keep\ndeclare -A x=([0]="new" [key]="keep" )\n',
  },
]) {
  test(`printf -v preserves prefix-bound array siblings: ${name}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    for (const command of basicCommands()) commands.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(`${script}; status=$?; echo "\${x[@]}"; declare -p x; exit "$status"`);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("printf -v evaluates a prefix-bound array subscript once", async t => {
  const { shell, commands } = setup({ env: { LC_ALL: "C" } });
  for (const command of basicCommands()) commands.register(command);
  t.after(() => shell.dispose());
  const result = await shell.exec('x=(old keep); i=1; x=temp printf -v "x[i++]" new; status=$?; declare -p x i; exit "$status"');
  assert.equal(result.stdout, 'declare -a x=([0]="old" [1]="new")\ndeclare -- i="2"\n');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const { name, invocation, first, diagnostic } of [
  { name: "invalid index", invocation: 'printf -v "x[-2]" new', first: "old", diagnostic: "bad array subscript" },
  { name: "partial formatting failure", invocation: "printf -v x 'new%Z'", first: "new", diagnostic: "invalid format character" },
]) {
  test(`printf -v retains prefix-bound siblings after ${name}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    for (const command of basicCommands()) commands.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(`x=(old keep); x=temp ${invocation}; status=$?; declare -p x; exit "$status"`);
    assert.equal(result.stdout, `declare -a x=([0]="${first}" [1]="keep")\n`);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.equal(result.exitCode, 1);
  });
}

test("printf -v keeps array publication within the enclosing local scope", async t => {
  const { shell, commands } = setup({ env: { LC_ALL: "C" } });
  for (const command of basicCommands()) commands.register(command);
  t.after(() => shell.dispose());
  const result = await shell.exec('x=(outer tail); f() { local -a x=(old keep); x=temp printf -v "x[1]" new; status=$?; declare -p x; return "$status"; }; f; status=$?; declare -p x; exit "$status"');
  assert.equal(result.stdout, 'declare -a x=([0]="old" [1]="new")\ndeclare -a x=([0]="outer" [1]="tail")\n');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
