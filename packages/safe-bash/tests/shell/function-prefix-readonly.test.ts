import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { standardCommands } from "../../src/commands/index.js";

// Recorded with GNU Bash 5.3.20, LC_ALL=C. No native shell runs in these tests.
for (const [name, source, stdout] of [
  ["restores the caller value and attributes", 'x=old; f(){ readonly x; }; x=temp f; declare -p x; x=next; echo "$x"', 'declare -- x="old"\nnext\n'],
  ["removes a previously unset binding", 'f(){ readonly x; }; x=temp f; echo "${x-unset}"; x=next; echo "$x"', 'unset\nnext\n'],
  ["discards explicit local changes to the prefix", 'x=old; f(){ local x=local; readonly x; }; x=temp f; declare -p x', 'declare -- x="old"\n'],
  ["discards a readonly declaration", 'x=old; f(){ declare -r x; }; x=temp f; declare -p x', 'declare -- x="old"\n'],
  ["restores nested prefixes", 'x=old; g(){ readonly x; }; f(){ x=inner g; declare -p x; }; x=temp f; declare -p x', 'declare -x x="temp"\ndeclare -- x="old"\n'],
  ["restores a caller local", 'x=old; g(){ readonly x; }; f(){ local x=local; x=temp g; declare -p x; }; f; declare -p x', 'declare -- x="local"\ndeclare -- x="old"\n'],
  ["preserves return status", 'x=old; f(){ readonly x=frozen; return 3; }; x=temp f; echo "$?"; declare -p x', '3\ndeclare -- x="old"\n'],
  ["keeps a nested readonly local scoped", 'x=old; g(){ local x=local; readonly x; }; f(){ g; }; x=temp f; declare -p x', 'declare -- x="old"\n'],
  ["discards an array local redeclaration", 'x=old; f(){ local -a x=(one two); readonly x; }; x=temp f; declare -p x', 'declare -- x="old"\n'],
  ["restores caller export and integer attributes", 'declare -ix x=7; f(){ readonly x; }; x=8 f; declare -p x; x=2+3; echo "$x"', 'declare -ix x="7"\n5\n'],
  ["restores the caller array", 'x=(old tail); f(){ readonly x; }; x=temp f; declare -p x; x[0]=next; echo "${x[*]}"', 'declare -a x=([0]="old" [1]="tail")\nnext tail\n'],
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

for (const [name, source, stdout] of [
  ["rejects writes inside the function", 'x=old; f(){ readonly x; x=changed; echo WRONG; }; x=temp f', ""],
  ["preserves readonly on an ordinary global", 'x=old; f(){ readonly x; }; f; declare -p x; x=changed; echo WRONG', 'declare -r x="old"\n'],
] as const) {
  test(`function readonly: ${name}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "shell: line 1: x: readonly variable\n");
    assert.equal(result.exitCode, 1);
  });
}
