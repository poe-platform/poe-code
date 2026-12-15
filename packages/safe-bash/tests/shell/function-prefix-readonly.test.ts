import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { standardCommands } from "../../src/commands/index.js";

// Recorded with GNU Bash 5.2, LC_ALL=C. No native shell runs in these tests.
for (const [name, source, stdout] of [
  ["retains the value and attributes", 'x=old; f(){ readonly x; }; x=temp f; declare -p x', 'declare -rx x="temp"\n'],
  ["creates the caller binding", 'f(){ readonly x; }; x=temp f; declare -p x', 'declare -rx x="temp"\n'],
  ["retains explicit local changes to the prefix", 'x=old; f(){ local x=local; readonly x; }; x=temp f; declare -p x', 'declare -rx x="local"\n'],
  ["retains a readonly declaration", 'x=old; f(){ declare -r x; }; x=temp f; declare -p x', 'declare -rx x="temp"\n'],
  ["propagates nested prefixes", 'x=old; g(){ readonly x; }; f(){ x=inner g; declare -p x; }; x=temp f; declare -p x', 'declare -rx x="inner"\ndeclare -rx x="inner"\n'],
  ["propagates through a caller local", 'x=old; g(){ readonly x; }; f(){ local x=local; x=temp g; declare -p x; }; f; declare -p x', 'declare -rx x="temp"\ndeclare -rx x="temp"\n'],
  ["preserves return status", 'x=old; f(){ readonly x=frozen; return 3; }; x=temp f; echo "$?"; declare -p x', '3\ndeclare -rx x="frozen"\n'],
  ["keeps a nested readonly local scoped", 'x=old; g(){ local x=local; readonly x; }; f(){ g; }; x=temp f; declare -p x', 'declare -- x="old"\n'],
  ["retains an array local redeclaration", 'x=old; f(){ local -a x=(one two); readonly x; }; x=temp f; declare -p x', 'declare -arx x=([0]="one" [1]="two")\n'],
  ["keeps subshell declarations isolated", 'x=old; f(){ (readonly x); }; x=temp f; declare -p x', 'declare -- x="old"\n'],
  ["keeps an ordinary readonly local scoped", 'x=old; f(){ local x=local; readonly x; }; f; declare -p x', 'declare -- x="old"\n'],
] as const) {
  test(`function prefix readonly: ${name}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("function prefix readonly rejects caller writes and retains the frozen value", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('x=old; f(){ readonly x; }; x=temp f; x=changed; echo "$x"');
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "shell: line 1: x: readonly variable\n");
  assert.equal(result.exitCode, 1);
  const retained = await shell.exec(`trap 'declare -p x' EXIT; x=old; f(){ readonly x; }; x=temp f; x=changed; echo WRONG`);
  assert.equal(retained.stdout, 'declare -rx x="temp"\n');
  assert.equal(retained.stderr, "shell: line 1: x: readonly variable\n");
  assert.equal(retained.exitCode, 1);
});
